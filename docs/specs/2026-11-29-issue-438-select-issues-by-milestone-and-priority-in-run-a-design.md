# Rank eligible issues with a project Selection skill — design

Issue: [#438](https://github.com/rochecompaan/patchmill/issues/438)

## Problem

Automatic selection takes the oldest open Ready or In Progress issue that has no
open dependency and does not wait on an open Planning pull request
(`selectRunIssue` in `src/kernel/issue-selection.ts`). A project that plans its
work with milestones, priority labels, a project board, or a list in a file
cannot use `patchmill run`, because selection ignores that plan. The operator
must start each issue with `run-once --issue N`.

The issue asks for milestone and priority order. Projects plan in many different
ways, so the maintainer chose a more flexible design. Each project can write a
**Selection skill** that ranks the eligible issues. The skill can read
milestones, labels, GitHub or Forgejo projects, a CSV file, or any other source.
Patchmill ships one example skill for milestone and priority order.

## Goals

- A project can configure a Selection skill that sets the order of the issues
  that selection starts.
- The kernel keeps all eligibility rules: status, dependencies, claims, and
  Planning pull request waits. The skill only orders issues that are already
  eligible. It can never make an ineligible issue start.
- `run-once --dry-run` shows the selected issue and the reason for its position.
- `patchmill run`, automatic `run-once`, and the console's automatic start use
  the same order, because they all use `selectRunIssue`. Web sessions always
  start an explicit issue, so they do not rank.
- An eligible In Progress issue comes before Ready work when a Selection skill
  is configured.
- It works on GitHub and on Forgejo/Gitea.
- With no Selection skill configured, selection does not change.
- A failed skill does not stop the Runner. Selection uses oldest first and
  prints a warning.

## Non-goals

- The kernel does not read milestones, due dates, or projects. The skill reads
  them with the host CLI. The host adapters do not change.
- The web board does not show the queue in the Selection skill's order. A later
  issue can add that.
- The ranking is not cached between passes. A skill can read sources that change
  outside the issue tracker, so a cache could hide a change.
- The ranking is not deterministic. The maintainer accepts that a dry run and a
  later run can choose differently. The project controls this through its skill.

## Anti-goals

- A ranking that bypasses dependencies, claims, or gates.
- A Runner that stops or loops on errors because the skill failed.
- A Pi session on each idle Runner pass when no choice exists.

## Approaches

The maintainer chose **A**.

- **A. Ranking skill. The kernel decides eligibility (chosen).** The kernel
  finds the eligible issues and gives them to the skill. The skill returns an
  ordered list with a reason for each issue. The kernel takes the first issue in
  that list. The safety rules stay in code, and the skill has full freedom over
  the order.
- **B. The skill picks one issue and the kernel checks it.** This is simpler,
  but a pick that turns out to be ineligible needs a second skill session, or
  selection must give up.
- **C. A command hook, like `cleanupHook`.** A script prints the ranked numbers.
  It is deterministic and costs no tokens, but each project must write code. A
  Selection skill can still tell its agent to run such a script, so A covers C.
- **Built-in milestone and priority order (the issue's proposal).** This was
  rejected because it fixes one planning style in the kernel. The example skill
  gives the same result as an opt-in.

## Decisions

### D1. Configuration

Add `skills.selection` to `PatchmillConfig` (`src/config/config.ts`). The type
is `string | null`. The default is `null`, which turns the Selection skill off.
A string is a skill directory path, resolved from the repository root, like the
other `skills.*` keys. The schema entry uses the existing `string|null` kind.

The installed example skill is at `.patchmill/skills/patchmill-issue-selection`.
`patchmill init` installs it but does not turn it on. The operator turns it on
with this setting:

```json
{ "skills": { "selection": ".patchmill/skills/patchmill-issue-selection" } }
```

### D2. Unchanged path without a skill

When `skills.selection` is `null`, `selectRunIssue` keeps its current algorithm
exactly: oldest first, lazy dependency checks, and lazy Planning pull request
checks. The existing tests stay valid without change.

### D3. Eligible set first

When a Selection skill is configured, automatic selection first finds every
eligible issue, oldest first. It uses the same checks as today:

1. The issue is open and its status is Ready or In Progress.
2. It has no open dependency. Unreadable dependencies print the current warning
   and skip the issue.
3. It does not wait on an open Planning pull request (`waitingPullRequest`).
   This prints the current warning and skips the issue.
4. Its issue lock is not held. A held lock means that another Run attempt is
   active, for example an Interactive Issue run in the console beside a Runner.
   The kernel checks this with `probeIssueLock` (`src/kernel/lock.ts`). It
   prints `Warning: Issue #N: another Run attempt is active; skipping it.` A
   probe error does not exclude the issue; the claim still refuses it later.

Check 4 is new and applies only on this path. Without it, D6 would put a locked
In Progress issue first on each Runner pass. The claim would refuse it, and the
Runner would go idle while Ready work waits.

Then:

- No eligible issue: selection returns `none`. No Pi session starts.
- One eligible issue: selection returns it with the reason "only eligible
  issue". No Pi session starts.
- Two or more: the kernel asks the Selection skill for an Issue ranking (D4).

This makes all idle Runner passes free when nothing can start. It also gives the
skill only issues that can really start, so the first ranked issue always runs.
The cost is that, with a skill, selection checks all candidates instead of
stopping at the first eligible one. Each candidate without an open dependency
gets one `collectFacts` call, which runs `git fetch --prune origin`, lists
remote branches, and makes host calls (`src/kernel/facts.ts`). With N such
candidates, one pass makes N fetches. This is acceptable for the expected size
of a Ready list. A later issue can share one fetch per pass if it is too slow.

Explicit selection (`--issue N`) and Conflict resolution do not change and do
not use the skill. Conflict resolution still comes before selection in
`runOneIssue`.

### D4. Ranking session

A ranking is one read-only Pi session, built like a triage session in
`src/kernel/triage.ts`:

- Run directory: `<runsDir>/selection/<runId>/`, with `prompt.md`,
  `session-1.log`, and `sessions/1/`.
- The working directory is the repository root. The kernel passes the skill path
  with `skillPath`. No extensions are loaded.
- Session cap: 15 minutes, or `pi.timeoutMinutes` when that is smaller. A
  ranking blocks the Runner, so a long phase cap must not make it long. The
  Stall policy does not apply, as for triage.
- The abort signal of the run passes to the session.

The envelope, `src/kernel/selection-envelope.md`, names the repository, the host
provider, and the skill path. It lists the eligible issues inside the
untrusted-content boundary. For each issue, it gives the number, title, status
(Ready or In Progress), labels, creation time, and URL. It does not include
bodies or comments. The skill can read more with read-only host CLI calls. The
list escapes the untrusted-boundary markers in titles and labels the same way as
`renderIssue` (`src/kernel/envelope.ts`), so an issue title cannot end the
boundary.

The envelope tells the agent to work read-only. The agent must not change files,
labels, issues, or repository state, and must not post comments. It must end
with exactly one JSON block:

```json
{
  "order": [
    { "issue": 41, "reason": "Milestone v1.2 (due 2026-12-05), priority:high" },
    { "issue": 37, "reason": "Milestone v1.2, no priority label" }
  ]
}
```

### D5. Result validation

`parseJsonBlock` (`src/kernel/result.ts`) reads the last JSON block. The result
is valid when `order` is an array of objects, each with an integer `issue` and a
non-empty string `reason`. One invalid entry makes the whole result invalid.
Extra fields are ignored, so a skill can add its own notes. The kernel trims
each reason and cuts it at 200 characters.

Then the kernel cleans the list:

- It drops numbers that are not in the eligible set, and later duplicates of a
  number. It prints one warning that names the dropped numbers.
- It adds each eligible issue that the list leaves out after the ranked issues,
  oldest first, with the reason "not ranked; oldest first".

If the cleaned list ranks no eligible issue, the ranking counts as failed (D7).
Then the kernel prints only the failure warning, not the dropped-number warning.

### D6. In Progress first

After the kernel cleans the ranking, it moves the eligible In Progress issues
before the Ready issues. Each group keeps the skill's order. In Progress work
can resume, so it finishes before new work starts. This rule applies only when a
Selection skill is configured (D2). Each In Progress issue that moves ahead of
at least one Ready issue gets the prefix "In Progress before Ready work; " on
its reason. This also applies to fallback reasons (D7).

### D7. Fallback

The ranking fails when the session times out, exits with an error, reports a
Provider failure, or returns no valid result (D5). It also fails when
`host.repository()` throws while the kernel builds the envelope. Then the kernel
prints a warning and uses the eligible set oldest first. D6 still applies, so
eligible In Progress issues still go first. Example warning:

```text
Warning: Selection skill failed: no result; using oldest first.
```

The failure reason comes from `parseJsonBlock`, the provider failure notice, or
the session state. The reason for each issue is then "oldest first (selection
skill failed)".

An aborted session is not a failure and prints no warning. Selection returns
`none`, so the run stops before a claim. The callers then report a stop, not "No
eligible issue":

- `runOneIssue` returns `no-work` without printing "No eligible issue" when its
  signal has aborted.
- `prepareInteractiveRun` returns `cancelled` when its signal has aborted.

### D8. Selection reason

`RunIssueSelection`'s `selected` variant gets a `reason: string`. Today's code
paths give these reasons:

- Explicit selection: "requested with --issue".
- No Selection skill: "oldest eligible issue".
- Conflict resolution keeps its current message and gets "conflict resolution"
  as its reason.

`runOneIssue` shows the reason:

- Dry run: `formatRunResult` gets a `selectionReason` field. It shows the reason
  as a "Selection" row in the "Issue and workspace" section.
- Other runs, when a Selection skill is configured and the selection was
  automatic or a Conflict resolution: one stderr line,
  `Selected issue #N: <reason>`. This puts the order in the Runner log. An
  explicit `--issue N` run prints no such line, because the console starts its
  automatically selected issue as an explicit run.

The interactive start (`prepareInteractiveRun`) reports the same line through
its `report` callback after an automatic selection.

### D9. Module ownership and seam

- `src/kernel/issue-ranking.ts` (new) owns the Issue ranking. It exports
  `rankEligibleIssues(input): Promise<RankedIssue[] | "aborted">`. Its input is
  the eligible issues (oldest first), the config, the repository, the
  dependencies that starting Pi needs, the signal, and `warn`. It returns every
  eligible issue exactly once, in final order, each with its reason. It owns D4
  to D7: the envelope, the session, validation, cleaning, In Progress first, and
  fallback. It does not throw for skill failures or for a failed
  `host.repository()` call (D7). It throws only when it cannot create or write
  the run directory, which is an environment fault, as in triage.
- `selectRunIssue` keeps eligibility (D3) and gets an optional
  `rank?: (eligible: TrackedIssue[]) => Promise<RankedIssue[] | "aborted">`
  input and an optional `lockHeld?: (issue: number) => Promise<boolean>` input
  for check 4. When `rank` is missing, D2 applies and `lockHeld` is not used.
  `runOneIssue` and `prepareInteractiveRun` give a `rank` function only when
  `config.skills.selection` is set. They build it from `rankEligibleIssues` and
  their own dependencies. They build `lockHeld` from `probeIssueLock` and the
  issue lock path `<runsDir>/issue-N/lock`.
- The seam is the `rank` function. Its production adapter is the Pi session in
  `issue-ranking.ts`. Tests of `selectRunIssue` use a fake function that returns
  a fixed order. Tests of `rankEligibleIssues` use a scripted Pi child, like
  `createTriagePi` in `test-support/triage-fixture.ts`, to cover valid, partial,
  invalid, and failed results.

Callers must know these rules:

- `rank` runs only with two or more eligible issues.
- `rank` returns each eligible issue exactly once, or `"aborted"` when the
  signal aborts. It never rejects for a skill failure. `"aborted"` makes
  selection return `none`.
- The first returned issue is the selection.

The envelope text, the result format, the session files, and the fallback stay
hidden inside `issue-ranking.ts`.

### D10. Example skill

Add `skills/patchmill-issue-selection/SKILL.md` and add it to `PATCHMILL_SKILLS`
in `src/cli/commands/init/skill-installer.ts`. It ranks by:

1. Milestone: open milestones by due date, earliest first. Milestones without a
   due date come next, by title. Issues without a milestone come last.
2. Priority label inside a milestone: `priority:critical`, `priority:high`,
   `priority:medium`, `priority:low`. An issue without one of these labels comes
   last.
3. Age: oldest first.

The skill reads milestones read-only with `gh` on GitHub and with `tea` or the
Forgejo API on Forgejo/Gitea. Each reason names the milestone, the priority, and
the age. To use another order, a project copies the skill, edits it, and points
`skills.selection` at its copy.

### D11. Documentation

Update each place that lists the skills keys or describes selection:

- `README.md`: the "Configuration" example and key list, a short selection-order
  paragraph in "Run issues", and the "Skills" section, which now says "Four
  keys".
- `site/src/content/docs/getting-started/configuration.md`: "Skills and Pi",
  which says that `skills` contains only four keys.
- `site/src/content/docs/reference/configuration-example.md`: the `skills`
  block.
- `GLOSSARY.md`: the "Session cap" entry names the ranking limit (D4).

Each place says that the default `null` keeps oldest first.

## Domain and architecture analysis

This change adds a module and a seam, so the domain-modeling and codebase-design
guidance apply. The repository has one context. There are no ADRs. The change
adds a new kind of agent session, but its trade-off is in this spec and it is
simple to reverse, so no ADR is necessary.

Terms:

- **Selection skill**: the new term for the skill that ranks eligible issues.
- **Issue ranking**: the new term for one ranking and its result.
- **Selection gate** already exists. It is a different concept: it decides
  whether a Run attempt may start at all, not which issue starts. The new terms
  do not use "gate", to keep these apart.
- "Work queue" is a rejected synonym in `GLOSSARY.md`, so the docs say "order",
  not "queue".

`GLOSSARY.md` gets both new terms (see Companion artifacts).

## Frontend design

This does not apply. The change has no browser-visible layout or interaction.
The only output change is one CLI row and one stderr line.

## Visual explanation

```mermaid
flowchart TD
    A[Open Ready / In Progress issues] --> B{skills.selection set?}
    B -- no --> C[Today's lazy oldest-first walk]
    B -- yes --> D[Eligible set: no open dependency, no Planning PR wait, lock free]
    D --> E{How many eligible?}
    E -- 0 --> F[none]
    E -- 1 --> G[select it: only eligible issue]
    E -- 2+ --> H[Selection skill session]
    H -- valid order --> I[Drop unknown numbers, append unranked oldest first]
    H -- failed or empty --> J[Warn, oldest first]
    I --> K[In Progress before Ready]
    J --> K
    K --> L[Select first with its reason]
```

The skill can only reorder the box under "Eligible set". Everything that decides
eligibility stays above it, in the kernel.

## Testing

- `selectRunIssue` with a fake `rank`: the order is used; with no `rank`,
  selection is unchanged; `rank` is not called for zero or one eligible issue;
  blocked, unreadable, waiting, and locked issues never reach `rank`; the
  explicit issue skips `rank`.
- `runOneIssue` and `prepareInteractiveRun`: a dry run shows the reason; the
  `Selected issue` line prints only for automatic selection; an abort during the
  ranking makes no claim and reports a stop, not "No eligible issue".
- `rankEligibleIssues` with a scripted Pi child: valid order, unknown and
  duplicate numbers dropped with a warning, missing issues appended, In Progress
  first, an invalid block, a nonzero exit, a timeout, an abort, a failed
  `host.repository()`, a title that contains the boundary marker, and the
  200-character cut.
- Config parsing: `skills.selection` accepts `null` and a string, and rejects
  other types.
- The example skill is prose, so it gets no automated test. A manual dry run on
  the patchmill-test repository checks it on GitHub.

Residual risk: the kernel has no host-specific code, so Forgejo/Gitea support
depends only on the example skill's `tea` and API instructions. No Forgejo test
repository is part of this work, so those instructions are checked by inspection
only.

## What is left to the builder

- The exact envelope wording, within D4.
- The `RankedIssue` type shape, within D9.
- Whether the `rank` builder lives in `run-once.ts` or `issue-ranking.ts`.

## Companion artifacts

- `GLOSSARY.md`: [Selection skill and Issue ranking](../../GLOSSARY.md)

## Planning review

### Entry 1 — combined pass with the plan

- Scope: this spec and
  `docs/plans/2026-11-29-issue-438-select-issues-by-milestone-and-priority-in-run-a-plan.md`,
  plus the `GLOSSARY.md` companion edits.
- Reviewer: canonical `reviewer` agent, model `claude-bridge/claude-opus-5-5`,
  thinking `high`. Base revision `6e6a337d577706341f2d0f31da1aac41f2696022`.
- Reviewed body SHA-256: spec
  `e84dec64aea955ccf0fee09c15682bee4b6f5c5712d4a709b2278ffe95187619`, plan
  `cd78000e3bfae97b447abe08b8806c7e81fa1bc3c072b12d2f2d5df0ade2355e`.
- Survey: the reviewer read `selectRunIssue`, its callers (`runOneIssue`,
  `prepareInteractiveRun`, the Runner work source, Web session start), the
  triage session pattern, `parseJsonBlock`, `renderIssue`, `collectFacts`, the
  config schema, the doctor skills check, and the skill installer. It found no
  rubric violation: `issue-ranking.ts` is deep, and the `rank` seam has real
  production and test adapters.
- Findings and dispositions:
  - B1 (blocker), a locked In Progress issue would be promoted and refused on
    each Runner pass: accepted. D3 check 4, D9 `lockHeld`.
  - S1, eager eligibility cost: accepted. D3 states the cost.
  - S2, an abort reports "No eligible issue": accepted. D7 caller mapping.
  - S3, the Web session claim and the extra selected line: accepted. Goals and
    D8.
  - S4, the untrusted-boundary escape: accepted. D4.
  - S5, the `host.repository()` error contract: accepted. D7 and D9.
  - S6, a long phase cap makes a long ranking: accepted. D4 uses at most 15
    minutes.
  - S7, stale docs: accepted. D11 lists README, site pages, and the glossary.
  - S8 to S11 are plan-only: see the plan record.
  - S12, small result gaps: accepted. D5, D6, and D7.
  - S9, Forgejo coverage: accepted as a residual risk in Testing.
- Inspection limits: no code changed, so no tests ran. Forgejo milestone output
  was not checked. Mermaid was read as source.
- Confirmation: a fresh scoped confirmation by the same agent and model found
  every finding resolved and no new blocker.
- Final body SHA-256 (helper):
  `09d6cb746f5276c810747b2f0f72c31bf3876304d16a16df76717a51ce9c2e62`. The
  confirmed text had SHA-256
  `69e79845cea98445a67b0a7fcfc9c3c5c0bfde900bda1bf4618db19a6bc3586f`. The helper
  value differs only by the blank line before this record.
- Outcome: `ready`.
