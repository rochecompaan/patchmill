# Rank issues with a selection hook

Issue: [#572](https://github.com/rochecompaan/patchmill/issues/572).

## Intent

A maintainer wants a script to decide the order in which Patchmill starts
issues. The order must be the same every time and cost no tokens. The web board
must be able to show it later. Today an agent session ranks the issues, and in
this repository that agent only copies the output of a script.

## Current state

- `selectRunIssue` in `src/kernel/issue-selection.ts` finds the eligible issues.
  With a `rank` function, it gives two or more eligible issues to that function
  and starts the first issue that is still not blocked.
- `rankingInputs` in `src/kernel/issue-ranking.ts` supplies `rank` when
  `skills.selection` is set. `rankEligibleIssues` starts the Pi session, checks
  its result, and falls back to oldest first.
- `src/kernel/run-once.ts` and `src/kernel/interactive-start.ts` both use
  `rankingInputs`. They cover `run-once`, `patchmill run`, and the console.
- In control-plane mode, the server assigns issues, oldest first. The runner
  then starts each one by number, so `skills.selection` has no effect there.
- `Issue` in `src/host/types.ts` has no milestone. In local mode, issues come
  from stored copies in `.patchmill/state`, not from a live listing.

## Goals

- The acceptance criteria AC1 to AC8 of the issue.
- One ranking function that the web board can call without a run.

## Non-goals

- The Queue view on the web board.
- Removal of `skills.selection` or of the `patchmill-issue-selection` skill.
- Ranking of control-plane assignments. See Open assumptions.
- A setting for the time limit of the hook.

## Configuration

`selectionHook` is an optional top-level string, next to `setupHook` and
`cleanupHook`. It has the rules of `setupHook`: a non-string value fails with
`Invalid type for selectionHook`. An empty string fails with
`Invalid value for selectionHook: use a script path, or omit it`.

| `selectionHook` | `skills.selection` | Order                   | Warning                  |
| --------------- | ------------------ | ----------------------- | ------------------------ |
| set             | not set            | hook                    | none                     |
| set             | set                | hook                    | the skill is ignored     |
| not set         | set                | skill, as before        | deprecated, use the hook |
| not set         | not set            | oldest first, as before | none                     |

The two warnings are:

- `skills.selection is deprecated and will be removed in a later release. Use selectionHook instead.`
- `skills.selection is deprecated and ignored, because selectionHook is set. Remove skills.selection.`

`run-once` and `patchmill run` print the warning once, on stderr, when the
command starts. `patchmill run` does not repeat it in each pass. The warning
depends only on the configuration, so `run-once --issue N` also prints it.

`patchmill doctor` gets a `selection` check with the status `warn`. It reports
the same warning, or a hook script that does not exist. When a hook is set, the
`skills` check does not look for the ignored Selection skill. Without a hook, a
missing Selection skill still fails that check.

## How the hook starts

A relative path resolves from the repository root of the main checkout. The
working directory is that root. The file extension selects the program:

| Extension             | Command                                        |
| --------------------- | ---------------------------------------------- |
| `.js`, `.mjs`, `.cjs` | the Node.js that runs Patchmill, then the path |
| anything else         | `bash -- <path>`                               |

The script needs no executable bit. A script in another language needs a short
Bash script that starts it. The hook inherits the environment of Patchmill, as
the other hooks do.

The hook has 60 seconds. A timeout or a stop request kills the hook and its
child processes. A stop request starts no issue, as today.

## Input

Patchmill writes one JSON object to stdin. The issues are the eligible ones,
oldest first:

```json
{
  "issues": [
    {
      "number": 41,
      "title": "Add login",
      "status": "ready",
      "labels": ["agent-ready", "priority:high"],
      "createdAt": "2026-11-02T08:00:00Z",
      "milestone": {
        "title": "v1.2",
        "state": "open",
        "dueOn": "2026-12-15T00:00:00Z"
      }
    }
  ]
}
```

- `status` is `ready` or `inProgress`.
- `milestone` is `null` when the issue has none. `state` is `open` or `closed`.
  `dueOn` is `null` when the milestone has no due date.
- A later release can add fields. A script must ignore fields that it does not
  know.
- The issue body and comments are not in the input.

### Where the milestone comes from

`Issue` gets an optional `milestone` field. Both host adapters set it in
`listOpenIssues` only. The REST issue lists of GitHub and Forgejo/Gitea already
return the milestone, so labels mode needs no extra call.

The stored copies of local mode do not supply the field. Copies that an earlier
Patchmill wrote from GitHub can already hold the raw `milestone` of the REST
API. `LocalWorkflowState` therefore drops a stored `milestone` when it reads a
copy, and `listIssuesSince` no longer returns one. A closed milestone or a new
due date does not update its issues, so a stored milestone can be old. When an
issue has no milestone field, the ranking reads `listOpenIssues` once and takes
the milestones from there. An issue that is not in that list gets `null`. If the
read fails, the ranking fails as in AC5, because an order without milestones
would look correct and be wrong.

## Output

The script exits with status 0 and writes one JSON object to stdout, with no
other text. It can write messages to stderr.

```json
{
  "order": [
    { "issue": 41, "reason": "milestone v1.2, priority:high", "group": "v1.2" }
  ]
}
```

- `issue` is an integer. `reason` is a string that is not empty.
- `group` is optional: a string, or `null` for no group. A blank string is no
  group.
- Patchmill first replaces control characters and line breaks in `reason` and
  `group` with spaces, and removes spaces at both ends. A `reason` that is then
  empty is invalid. It then cuts each text at 200 characters. The prefix
  `In Progress before Ready work;` that Patchmill can add does not count.

The rules after the ranking are the rules that the skill has today:

- Patchmill ignores an unknown or repeated issue number and prints a warning.
- Eligible issues that the script did not rank come last, oldest first, with the
  reason `not ranked; oldest first`.
- In Progress issues move before Ready issues.
- `selectRunIssue` still checks the dependencies of the first issue again.

`run-once --dry-run` shows the reason in its `Selection` row.

## Failures

Each failure below prints one warning,
`Selection hook failed: <cause>; using oldest first.` The run continues.

| Failure                          | Cause in the warning                                |
| -------------------------------- | --------------------------------------------------- |
| The script is not a file         | `script not found: <path from the configuration>`   |
| Exit status is not 0             | `exit code <n>: <stderr, one line, 300 characters>` |
| No result in 60 seconds          | `timed out after 60 seconds`                        |
| stdout is not JSON, or too long  | `the output is not valid JSON`                      |
| Wrong shape                      | the field that is wrong, such as `order[0].issue …` |
| No entry names an eligible issue | `the result ranks no eligible issue`                |
| The milestones cannot be read    | `could not read milestones: <error>`                |

The reason of each issue is then `oldest first (selection hook failed)`.

Patchmill keeps the first 10 million characters of stdout and of stderr, and
drops the rest. A script that prints without end can then not use all memory. An
order that is longer is cut, so it is not valid JSON.

## The ready-made script

Patchmill ships `workflow-scripts/selection/by-milestone.mjs`. `patchmill init`
installs it at `.patchmill/workflow-scripts/selection/by-milestone.mjs`, with
the scripts that it installs today. A project turns it on with one line:

```json
{ "selectionHook": ".patchmill/workflow-scripts/selection/by-milestone.mjs" }
```

The script sorts with the keys of the `patchmill-issue-selection` skill:

1. Open milestones with a due date, earliest first. Then open milestones without
   a due date, by title. Then issues without an open milestone.
2. The highest label of `priority:critical`, `priority:high`, `priority:medium`,
   and `priority:low`. Then no priority label.
3. Creation time, oldest first. Then issue number.

Milestones with the same due date sort by title, so that the issues of one
milestone stay together. The skill does not say what to do in this case.

`group` is the title of the open milestone. An issue without one has no group. A
reason looks like
`milestone v1.2 (due 2026-12-15), priority:high, created 2026-11-02`.

## This repository

- `patchmill.config.json` gets
  `"selectionHook": "scripts/roadmap-selection.mjs"` and loses
  `skills.selection`.
- `scripts/roadmap-selection.mjs` reads the input from stdin and no longer calls
  `gh`. `rankRoadmapIssues(issues)` in `scripts/roadmap-selection-lib.mjs` keeps
  its sort keys and reasons, and reads the input format above. Its groups are
  `Bugs and retro`, the milestone title, or none.
- The mockup build in `docs/mockups/web/src` uses this function and changes with
  it.
- `.agents/skills/patchmill-roadmap-selection` is removed.

## Architecture

Three modules in `src/kernel` own the ranking:

- **`selection-hook.ts` (new)** owns the hook: milestones, input, start, time
  limit, and output. Its interface is one function:

  ```ts
  rankWithHook(input: {
    eligible: TrackedIssue[];   // oldest first
    hook: string;               // as configured
    repoRoot: string;
    runner: CommandRunner;
    host: Pick<Host, "listOpenIssues">;
    signal?: AbortSignal;
    timeoutMs?: number;         // default 60 seconds
    warn: (message: string) => void;
  }): Promise<RankedIssue[] | "aborted">
  ```

  It never rejects because of a hook failure. It writes no files and needs no
  Pi, lock, or run directory, so the web board can call it. An empty list starts
  no script.

- **`issue-order.ts` (new)** owns the rules that the hook and the skill share:
  the shape of `order`, unknown and missing issues, In Progress first, and the
  fallback. This code moves out of `issue-ranking.ts`. `RankedIssue` moves with
  it and gets an optional `group`.
- **`issue-ranking.ts`** keeps the skill session and `rankingInputs`, which
  selects the hook, the skill, or neither. Only `rankingInputs` needs the
  command runner. The dependencies of the skill session do not change. A later
  release can delete the session without a change to the other two modules.

`selectRunIssue` does not change. The host and the command runner enter as
arguments, and tests use the existing fake host and real scripts. No new adapter
is necessary.

The host is external: both adapters give the raw milestone to one parser,
`listedMilestone`, as they do for comment counts.

**Domain terms.** `GLOSSARY.md` gets **Selection hook**. **Issue ranking** is
now the result of a hook or a skill. **Selection skill** is marked as
deprecated. The ready-made script is a Selection hook, not a Shared script.
There is no conflict with an ADR, because the repository has none.

**Frontend design** does not apply. Only terminal text changes.

## Approaches

1. **Node or Bash by file extension (selected).** The ready-made script needs
   only the Node.js that already runs Patchmill.
2. **Always `bash <path>`, as the other hooks.** A Node script then needs a
   wrapper and `node` on `PATH`. A ready-made Bash script needs `jq`, which
   cannot parse dates with a time zone offset, as Forgejo sends them.
3. **Start the file directly, with its `#!` line.** A missing executable bit
   then breaks the hook, and the other hooks do not need one.

## Verification

| Criterion | Check                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC1       | Tests of `runOneIssue` and `prepareInteractiveRun` with a real script and a Pi command that must not start.                                                              |
| AC2       | Adapter tests for both hosts. A hook test that compares the full input. A test with issues that have no milestone field. A local-mode test with an old stored milestone. |
| AC3       | Hook tests for reason and group. A dry-run test for the reason.                                                                                                          |
| AC4       | Hook tests for unknown issues and In Progress first. The tests of `selectRunIssue` stay as they are.                                                                     |
| AC5       | One hook test for each row of the failure table.                                                                                                                         |
| AC6       | Tests that run the shipped script through `rankWithHook`. The package test and `npm run skills:check` find a missing file.                                               |
| AC7       | Tests of the warning, of the precedence, and of the two commands. The existing skill tests pass.                                                                         |
| AC8       | The roadmap tests in the new format. `patchmill run-once --dry-run` in this repository.                                                                                  |

## Open assumptions

- **Must the hook also order assignments in control-plane mode?** The issue
  names `patchmill run`, and that command also has a control-plane mode. There,
  the server selects the issue in a database transaction, and `skills.selection`
  has no effect today. This design keeps that behaviour and documents it. The
  reason: a hook on the server needs its own design, and the issue does not
  mention it.

## Companion artifacts

- `docs/specs/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-design-page.html`:
  [Design page](2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-design-page.html)
- `GLOSSARY.md`: [Glossary](../../GLOSSARY.md)

## Planning review

### 2026-12-29: specification and plan

- **Scope:**
  `docs/specs/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-design.md`
  and
  `docs/plans/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-plan.md`,
  together.
- **Reviewer:** `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking `medium`, fresh context. Base revision
  `974b986b6cf95d50476cfb2c54a3d9f0cda39a49`.
- **Reviewed body SHA-256:** specification
  `8859c76a4180b120ab8d4c1a803f65696a94b3aefca8964c26ec0d7f3dc425a2`, plan
  `36bcbc229ac6fc7ecc304681dc12e8a5fa55384d37cb32add0d946e166ca1c71`.
- **Survey:** `selectRunIssue` owns eligibility and `rankingInputs` supplies the
  ranking. The split into `issue-order.ts` and `selection-hook.ts` has useful
  depth and needs no new adapter. Control-plane selection is separate. There is
  no ADR conflict.
- **Findings, all accepted:**
  - B1, old local copies can hold a raw milestone: `LocalWorkflowState` drops
    it, with an upgrade test (Task 1).
  - B2, a required `runner` changes the skill interface: only the `deps` of
    `rankingInputs` need it (Task 4).
  - B3, `doctor`: the check list test changes, and an ignored skill no longer
    fails the `skills` check (Task 5).
  - B4, the design page left out the script contract, the ready-made order, and
    the limit of two issues: added.
  - S1, clean the text before the check for an empty reason: specified and
    tested. S2, the dry run depends on live issues: expected results for each
    case. S3, a wrong test count on the page: removed.
- **Open assumption:** control-plane assignments stay oldest first. See the
  specification.
- **Limits:** the reviewer ran no implementation tests and no live dry run. No
  implementation exists yet.
- **Confirmation:** a fresh reviewer, with the same model, checked plan body
  `e370724e7b9453463cd0b78d59e3fea1247bd889d0f7bbcce5643249c78c61e7`. It found
  B1 to B4, S1 and S3 resolved, and no new blocker. It found one error left in
  S2: with one eligible issue, the reason is `only eligible issue`. Accepted:
  Task 7, Step 6 now says this. This one text changed after the confirmation,
  and no reviewer has read it again.
- **Final body SHA-256:** specification
  `9001d83ffd2cc46e708690188c8cb3afc04a63f1518c1b6198ca5c2a1bec7188`, plan
  `551741ac40e6896e3227bfd65b273b3ef97e2b204e2de85b223c65220fd5fd0f`.
- **Outcome:** `ready`
