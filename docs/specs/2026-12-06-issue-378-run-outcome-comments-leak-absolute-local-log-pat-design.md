# Keep absolute local paths out of Patchmill issue comments

Issue: [#378](https://github.com/rochecompaan/patchmill/issues/378)

## Intent

Patchmill posts issue comments on a host that can be public or shared. Today an
outcome comment can contain the absolute path of a local session log, for
example `/home/<user>/projects/<private-repo>/.patchmill/runs/...`. This path
shows the operator's user name, the home directory layout and the local name of
the checkout. It is useless to every reader except the operator on that machine.

After this change, an issue comment that Patchmill writes does not contain the
repository root or the operator's home directory. The comment still tells the
operator where to find the log of the run.

### Amended acceptance criterion

The issue asks that no comment contains an absolute filesystem path. The
maintainer accepted a narrower criterion: no issue or pull request comment that
Patchmill writes contains the repository root or the operator's home directory.
Other absolute paths, for example `/tmp/...` or `/nix/store/...` in an error
message, can stay. They do not show the operator's identity or the project name.
The outcome comment itself contains no absolute path at all.

## Current behavior

- `verifyOutcome` in `src/kernel/verify.ts` builds the stop reason. Two branches
  end the reason with `Log: ${input.logPath}`:
  - the failure reason: stall block, timed out, aborted, or a result that did
    not parse (line 122);
  - a missing result block that the repository facts do not prove (line 167).
- `run-once.ts` passes `launch.logPath`, an absolute path that
  `preparePhasePrompt` (`src/kernel/interactive-loop.ts`) builds as
  `<repoRoot>/<paths.runsDir>/issue-N/<runId>/session-K.log`.
- The reason becomes `stop.summary`. `publishAttemptStop`
  (`src/kernel/publish.ts`) gives it to `WorkflowState.setStatus`.
  `LabelWorkflowState` formats it with `kernelComment` and posts it with
  `Host.commentIssue`.
- Other text also reaches comments without a filter:
  - `stop.summary` can be a raw caught error message (`run-once.ts`, the `catch`
    that sets `stop.summary = error.message`). Git and file system errors often
    name the worktree or a run directory.
  - Warnings such as `PR cost report unavailable: <error>` go into the comment.
  - Question comments (`question` of a status update) are worker text that the
    local and control-plane workflows post with `Host.commentIssue`.
- The `Log: ${logPath}` strings in `src/kernel/merged-cleanup.ts` do not reach a
  comment. They go to `input.report` (stderr), the cleanup log and
  `CleanupResult.warnings`. `run-once.ts` runs the cleanup after it publishes
  the stop, and `merged-cleanup-sweep.ts` does not publish. This change does not
  touch them.
- The Retro agent writes host text itself. With
  `retro.unattended: "file-issues"` (default `"off"`), the `patchmill-retro`
  skill runs `gh issue create`, `gh issue comment` (or the `tea` commands)
  directly. These calls do not go through `Host.commentIssue`. The skill tells
  the agent to "cite paths", and the Retro source map gives absolute paths
  (`RetroSource.path` in `src/kernel/retro-sources.ts`).
- `stop.summary` also goes to local output: the console summary of
  `formatRunResult`, `result.json` (`outcome.summary` and the progress summary),
  and the web UI stop reason. The `logPath` that `formatRunResult` receives is
  the aggregate `pi.log` of the run, not `session-K.log`.

## Decision

The maintainer chose two parts: a source fix and a guard.

### Part 1: source fix in the outcome reason

`verifyOutcome` no longer receives an absolute path. It receives the run ID and
a log reference: the path of the session log as the operator can find it from
the checkout that ran Patchmill. The two `Log: <path>` suffixes become one
sentence:

```text
The session was aborted. Console shut down. Run ID: 20261119-063951-ab12. The session log is at `.patchmill/runs/issue-42/20261119-063951-ab12/session-1.log` in the checkout that ran Patchmill.
```

A new function `logReference` in `src/kernel/log-reference.ts` makes the
reference:

- If the log is inside the repository root, the reference is the path relative
  to the root, with `/` separators.
- If the log is outside the root (an absolute `paths.runsDir`), the reference is
  `<paths.runsDir>/` followed by the path relative to the runs directory, for
  example `<paths.runsDir>/issue-42/<runId>/session-1.log`.

`run-once.ts` calls `logReference` with `repoRoot`, the absolute runs directory
and `launch.logPath`, and passes the result and `runId` to `verifyOutcome`.

### Part 2: guard at the comment boundary

A new pure function `redactLocalPaths` in `src/host/public-text.ts` removes
local roots from text that leaves the machine:

1. The repository root followed by `/` and a path name is removed, so the rest
   is a relative path: `/home/u/proj/.worktrees/a` becomes `.worktrees/a`.
2. A repository root with nothing after it (or only `/`) becomes `./`.
3. The home directory (`os.homedir()`) becomes `~`.

The function replaces a root only between two path boundaries:

- **Left boundary:** the start of the text, or a character before the root that
  is not a letter, digit, `_`, `.`, `~`, `/` or `-`. So the root `/repo` does
  not match inside `https://github.com/owner/repo/pull/3`, and the root
  `/home/u/proj` does not match inside `x/home/u/proj/a`.
- **Right boundary:** `/`, the end of the text, a character that is not a
  letter, digit, `_`, `.` or `-`, or a `.` that ends a sentence (not followed by
  a letter, digit, `_` or `-`). So `/home/u/projects/patchmill-test` does not
  match the root `/home/u/projects/patchmill`.

The function replaces the longer root first, so a repository inside the home
directory gives a relative path, not a `~` path. It ignores an empty root and
the root `/`.

Both host adapters apply it in `commentIssue`, the one method that writes issue
and pull request comments:

- `GitHubHost.commentIssue` (`src/host/github-gh.ts`)
- `ForgejoHost.commentIssue` (`src/host/forgejo-tea.ts`)

Each adapter already holds `repoRoot`. The home directory comes from
`os.homedir()` by default. The adapter constructors accept an optional `home`
option so tests can inject it.

This guard covers every comment that Patchmill posts through the host: outcome
comments, gate comments, question comments, triage comments and caught error
messages. It does not depend on the caller. The `Host.commentIssue` interface
gets a doc comment that states this rule, because the test stand-in `FakeHost`
(`test-support/fake-host.ts`) does not apply it and a future adapter must.

### Part 3: rule for Retro host text

The Retro agent writes its issues and comments with the host CLI, so the guard
does not reach it. The `patchmill-retro` skill gets one rule in its Filing
section: issue bodies and comments cite paths relative to the repository root,
or with `~` for the home directory, never as absolute paths. The source map
stays absolute, because the agent needs absolute paths to read the files.

The change goes into `skills/patchmill-retro/SKILL.md`.
`patchmill skills update` then copies it to
`.patchmill/skills/patchmill-retro/SKILL.md` and updates its SHA-256 in
`.patchmill/skills/patchmill-skill-pack.json`. The same command also copies the
pending #478 edits of the planning and implementation skills. The maintainer
accepted this refresh in this change.

### Behavior after the change

| Text                                       | Before                                | After                                    |
| ------------------------------------------ | ------------------------------------- | ---------------------------------------- |
| Aborted or timed-out outcome comment       | `Log: /home/u/proj/.patchmill/runs/…` | Run ID and `.patchmill/runs/…` reference |
| Error message with a worktree path         | `/home/u/proj/.worktrees/agent-…`     | `.worktrees/agent-…`                     |
| Error message with a path outside the repo | `/home/u/.cache/…`                    | `~/.cache/…`                             |
| Retro issue or comment                     | can cite absolute paths               | relative or `~` paths (skill rule)       |
| Stop summary: console, run records, web UI | `Log: /home/u/proj/.patchmill/runs/…` | Run ID and `.patchmill/runs/…` reference |
| Console `Log` line, stderr messages        | absolute paths                        | absolute paths (no change)               |
| Pull request body (cost table)             | no local paths                        | no change                                |

### Interface

```ts
// src/kernel/log-reference.ts
export function logReference(input: {
  repoRoot: string;
  runsDir: string; // absolute
  logPath: string; // absolute
}): string;

// src/host/public-text.ts
export function redactLocalPaths(
  text: string,
  roots: { repoRoot: string; home: string },
): string;

// src/kernel/verify.ts — VerifyInput
//   logPath: string  →  runId: string; logReference: string
```

Callers must know one rule: `verifyOutcome` text is public text. A caller passes
a reference, never an absolute path.

## Non-goals

- Do not filter absolute paths outside the repository root and the home
  directory (see the amended acceptance criterion). A general path pattern would
  also change URLs and other text.
- Do not remove absolute paths from local output. The stop summary in the
  console, `result.json`, `progress.json` and the web UI changes to the relative
  reference, because it is the same text as the comment. The separate `Log` and
  `Sessions` lines of the console summary and stderr messages keep absolute
  paths.
- Do not filter pull request bodies or issues that `setup-test-repo` creates.
  Patchmill writes only the cost table into a pull request body, and it has no
  paths.
- Do not change `merged-cleanup.ts`. Its paths stay local.
- Do not resolve symbolic links. The guard matches the `repoRoot` string that
  Patchmill uses to build its paths.

## Domain and architecture

This is not an architecture change. It adds two small pure functions and one
skill rule, and does not change modules, seams or domain terms. It uses the
existing terms Issue run and run ID (the `runId` of a Run attempt) as the code
uses them. No glossary or ADR changes.

The guard sits in the host adapters because `Host.commentIssue` is the only
method through which the kernel writes a comment. The Retro agent is the one
writer that bypasses it; Part 3 covers it. The adapters already know `repoRoot`,
so no new dependency enters the kernel. The rule lives in one module
(`public-text.ts`) that both adapters call.

## Frontend design

Does not apply. The change is to backend text. No browser-visible layout or
interaction changes.

## Testing

- `src/kernel/verify.test.ts`: a regression test for the aborted-session outcome
  comment. It asserts that the comment contains the run ID and the relative log
  reference, and that it does not match ``/(^|[\s`(])\/[^\s/]/m`` (an absolute
  path). The existing tests that assert `input.logPath` change to assert the
  reference. The test for the missing, unproven result block also asserts the
  reference.
- `src/kernel/run-once-failures.test.ts`: the timed-out run comment, through
  `run-once` and the fake host, has the run ID and the log reference, and it
  does not contain the fixture's repository root.
- `src/kernel/log-reference.test.ts`: a log inside the root gives a relative
  path; a log outside the root gives a `<paths.runsDir>/` reference.
- `src/host/public-text.test.ts`: repository root to relative path; bare root to
  `./`; home to `~`; the sibling directory `patchmill-test` stays; a repository
  inside the home directory gives a relative path; an empty root and `/` change
  nothing; URLs stay, also when a root such as `/repo` or `/root` occurs inside
  the URL.
- `src/host/github-gh.test.ts` and `src/host/forgejo-tea.test.ts`: the body that
  `commentIssue` sends to the CLI has no repository root and no home directory.

- The Retro skill rule is document text. The Testing Value Gate excludes a test
  for it. Verification reads the diff, and `npm test` runs the existing skill
  installer and skill-pack tests.

## Verification

Run `npm test` and `npm run lint`. After `patchmill skills update`, make sure
that `git status` shows only these changes under `.patchmill/skills`: the Retro
`SKILL.md` copy, the manifest, and the planning and implementation `SKILL.md`
copies. The last two carry the pending refresh of #478, which the maintainer
accepted in this change. Run `npm ci` in the worktree first, so the update reads
the locked dependencies and not a stale tree. Do not commit any other changed
file. Dependencies do not change, so the Nix build is not required.

## Visual explanation

The diagram shows where the absolute path enters today, and the two places that
stop it after the change.

```mermaid
flowchart LR
  L["launch.logPath<br/>/home/u/proj/.patchmill/runs/…"] --> R["logReference()<br/>.patchmill/runs/…"]
  R --> V["verifyOutcome<br/>Run ID + reference"]
  E["caught errors, warnings,<br/>questions"] --> S
  RS["Retro agent<br/>gh / tea"] -- "skill rule:<br/>relative or ~ paths" --> C
  V --> S["stop.summary → setStatus<br/>kernelComment"]
  S --> H["Host.commentIssue<br/>redactLocalPaths()"]
  H --> C["issue comment<br/>no repo root, no home"]
  L -. "absolute path stays" .-> O["console Log line,<br/>stderr messages"]
```

## Companion artifacts

None.

## Planning review

### Review 1 (combined: spec and plan)

- Scope: the spec and the plan together (no gate; the boundary is the start of
  implementation).
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision: `ecf6af9`.
- Reviewed body SHA-256: not recorded for the initial pass (earlier drafts of
  both documents).
- Survey: `verifyOutcome` (`src/kernel/verify.ts:122,167`) adds the absolute
  `launch.logPath`. `verifyPlanningApproval` and `run-once.ts` are the only
  callers. Comments leave the machine through `Host.commentIssue` (two adapters:
  `GitHubHost`, `ForgejoHost`). `FakeHost` bypasses the adapters. The Retro
  agent writes host text with `gh`/`tea` directly.
- Findings and dispositions:
  - B1 (blocker): the guard had no left boundary, so a short root matched inside
    URLs. Accepted: added a left boundary and test rows with `/repo` and `/root`
    roots.
  - B2 (blocker): the Retro agent bypasses `Host.commentIssue`. Escalated to the
    maintainer, who chose a skill rule. Accepted: spec Part 3 and plan Task 3.
  - H1 (human question): the guard narrows acceptance criterion 1. The
    maintainer accepted the narrower criterion. Recorded in "Amended acceptance
    criterion".
  - S1–S5 (suggestions): accepted. Added the `run-once-failures.test.ts:597`
    assertion, corrected the local-output description, aligned the regex, mapped
    a bare root to `./`, and added a doc comment on `Host.commentIssue`.
- Confirmation: B1, B2, H1 and S1–S5 resolved. New blocker R1: `skills update`
  also refreshes the pending #478 drift and stale files. The outcome was
  `blocked`; the maintainer ruled to accept the #478 refresh (option a). The
  documents changed, so Review 2 followed.
- Limits: the reviewer did not run `npm test`, `npm run lint` or
  `skills update`; the redaction rows were checked with a scratch
  implementation.
- Outcome: `blocked` (superseded by Review 2).

### Review 2 (combined: spec and plan)

- Scope: the spec and the plan together, after the maintainer's R1 ruling.
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision: `ecf6af9`.
- Survey: `skills update` (`src/cli/commands/skills/main.ts`) refuses when a
  manifest file is missing or changed. `installSkills` resolves packages from
  the worktree, which has no `node_modules`, so it reads the parent checkout's
  stale tree.
- Findings and dispositions:
  - R1 correction confirmed: four written paths, the `git add` list, and spec
    and plan agreement are correct. The new `see /home/u/proj/.` row is correct.
  - R2 (blocker): the stale-file recovery (delete files, rerun) makes the update
    refuse. Accepted: run `npm ci` in the worktree before the first
    `skills update`; stop and report any other changed path.
  - S1 (suggestion): say "in the worktree". Accepted.
- Confirmation: R2 and S1 resolved, no new blocker, spec and plan agree.
- Limits: the reviewer did not run `npm ci` or `skills update`; counts come from
  a read-only simulation.
- Final body SHA-256: spec
  `93b1bf25d60e3a206085f71a5503ffb07e73d40a15ab39735181399d1acb4b61`; plan
  `791b693009f9af6789933488cef5fe6b8466e28c4bce79464ac60a4a7dbb080c`. The plan
  was compared with the spec at that hash.
- Outcome: `ready`.
