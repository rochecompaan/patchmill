# Patchmill helper commands for cost, Retro sources and status

Issue: [#496](https://github.com/rochecompaan/patchmill/issues/496). Part of
[#337](https://github.com/rochecompaan/patchmill/issues/337).

## Intent

The workflow engine of #337 moves deterministic work out of the kernel into
scripts. Some steps need data or state that only Patchmill has: the cost of the
runs of an issue, the session files that a Retro reads, and the workflow status
of an issue. Today only kernel code can get this data. This issue adds three
Helper commands, so that a script or an agent can get the data from the CLI:

- `patchmill cost --issue N [--json]`
- `patchmill retro sources --issue N`
- `patchmill status --issue N` in every state tracking mode, and
  `patchmill status set --issue N <status> [--summary TEXT]`

This issue delivers the "Patchmill helpers" row of the #337 Decided design,
except `patchmill step`, which belongs to the engine. #337 has no Parent spec
file. Its Decided design section is the parent design. This spec keeps its
terms. It decides only what #337 leaves open: output formats, errors, the Retro
scope of a read-only command, and the labels mode behavior of
`patchmill status`.

## Current behavior

- **Cost.** `readIssueCostReport(issueDir)` (`src/kernel/issue-cost.ts`) groups
  the session usage of all retained Run attempts of an issue by phase and model.
  `upsertRunCostSection` (`src/kernel/pr-cost.ts`) renders the report as a
  Markdown table between the markers `<!-- patchmill-run-cost:start -->` and
  `<!-- patchmill-run-cost:end -->`. `publishIssueCost` writes it into the pull
  request body. The web board reads the same report
  (`src/web/issue-final-usage.ts`).
- **Retro sources.** `collectRetroSources(scope, issueDir)` and
  `renderRetroSourceMap` (`src/kernel/retro-sources.ts`) build the Retro source
  map. The scope (Run attempt IDs and `since`) comes only from `claimRetro`
  (`src/kernel/retro-record.ts`). `claimRetro` writes a Retro record, so a
  read-only caller has no way to get a scope.
- **Status.** `patchmill status` (`src/cli/commands/status/main.ts`) reads the
  local state copy in local mode and the control plane in control-plane mode. In
  labels mode, `stateTrackingMode(config).status` is `refused`. Only kernel code
  and `patchmill release` record a Status change, through
  `WorkflowState.setStatus` (`src/kernel/workflow-state.ts`).

## Goals

- A script can print the cost report of an issue as Markdown or JSON. The
  Markdown is the same text that the kernel puts into the pull request today.
- A script or a Retro agent can print the Retro source map of the newest claimed
  Retro of an issue, which belongs to an actual Issue run end, without a change
  to Patchmill state.
- `patchmill status` works in labels, local and control-plane modes.
- A script can record a Status change in every state tracking mode.
- Each error names the issue and the reason, and the exit code is 1.
- Kernel behavior and kernel output do not change. The kernel and the commands
  call the same functions.

## Non-goals

- Writing the cost report into a pull request. A shared script of #337 does
  that, with the output of `patchmill cost`.
- `patchmill step` and the workflow engine.
- JSON output for `retro sources` and `status`. The issue asks for JSON only for
  `cost`. A later issue can add it when a script needs it.
- `patchmill status --all` in labels mode. Labels mode reads only the open
  issues from the forge.
- A cost report that includes the active Run attempt. See
  [Cost](#patchmill-cost).

## Anti-goals

- A Helper command that changes the forge: pull requests, branches, or labels
  outside labels mode.
- A Helper command that takes the issue lock. The engine holds the issue lock
  while it runs a step. A command step that calls a Helper command must not wait
  for that lock.
- A second renderer of the cost table that can drift from the kernel.

## Approaches

1. **Thin CLI commands over the existing kernel functions (chosen).** Each
   command parses arguments, resolves the issue folder, calls the kernel
   function that the kernel already uses, and prints the result. Two small
   kernel changes make this possible: the cost table renderer moves out of
   `upsertRunCostSection`, and `retro-record.ts` gets a read-only reader of the
   newest Retro record. The kernel keeps one code path.
2. **New command-only readers.** Each command reads the run folders itself.
   Rejected: two readers of the same records drift, and the issue requires that
   the kernel can call the same functions.
3. **One `patchmill query <kind>` command.** Rejected: #337 names
   `patchmill cost`, `patchmill status` and `patchmill retro sources`, and one
   generic command hides the arguments of each question.

## Design

### Shared rules

- The issue argument is `--issue N`, with `N` a positive integer (`/^[1-9]\d*$/`
  and `Number.isSafeInteger`), as `patchmill status` and `patchmill release`
  check it today.
- `--help`, `-h` or `help` as the only argument prints the help text of the
  command and exits 0.
- A usage error prints one reason line and the help text to stderr, and exits
  1.
- After a valid issue number is known, a runtime error prints
  `Issue #N: <reason>` to stderr and exits 1. This includes
  `patchmill status --issue N` in all three modes. When a message already starts
  with `Issue #N`, the command does not add the prefix again. Errors of
  `patchmill status` and `patchmill status --all` stay as they are, because no
  single issue is known.
- The commands find the issue folder with `issueRunsDir(config, repoRoot, N)`
  (`src/kernel/retro-session.ts`): `<repoRoot>/<paths.runsDir>/issue-N`.
  `repoRoot` is the current directory. Callers must run the commands from the
  checkout that owns the configuration and the runs folder, which is the main
  checkout. An issue worktree has no runs folder, so the commands report no data
  there.
- No Helper command takes the issue lock.
- `patchmill cost` and `patchmill retro sources` read only local files. They
  work in every state tracking mode. In control-plane mode they see only the Run
  attempts of this clone.

### `patchmill cost`

```text
patchmill cost --issue N [--json]
```

The command calls `readIssueCostReport(issueDir)` without a current run.

- **Markdown (default).** The command prints the result of a new function
  `renderRunCostReport(report: IssueCostReport): string`. It returns the text
  between the markers that `upsertRunCostSection` writes today: the
  `## Patchmill run cost` heading, the table, and the note. It has no markers.
  The markers belong to the caller: the kernel today, and the `pr-body-section`
  script of #337 later. `upsertRunCostSection` calls `renderRunCostReport`, so
  the kernel output stays the same byte for byte.
- **JSON (`--json`).** The command prints
  `JSON.stringify({ issue: N, rows, total }, null, 2)`. `rows` and `total` are
  the fields of `IssueCostReport` without change. Each row is
  `{ phase, model, usage }`. `usage` is a `PiUsage`: `inputTokens`,
  `outputTokens`, and `costUsd` and `unpriced` when the report has them.
- **No usage.** When the issue folder does not exist, or `readIssueCostReport`
  returns `undefined`, the command exits 0. Markdown prints nothing to stdout.
  JSON prints `null`. Both print `Issue #N has no recorded session usage.` to
  stderr. The kernel also skips the pull request section in this case.
- **Errors.** When `readIssueCostReport` throws (for example
  `Run metadata unavailable: <dir>`), the command prints
  `Issue #N: cost report unavailable: <message>` and exits 1.
- **Active Run attempt.** A Run attempt that has sessions but no `result.json`
  makes `readIssueCostReport` throw. The kernel avoids this because it passes
  the current run as `current`. The command has no current run, so it fails
  during an active Run attempt. The engine issue of #337 must decide how a cost
  step records the active attempt before it calls the command. This issue does
  not change `readIssueCostReport`.

### `patchmill retro sources`

```text
patchmill retro sources --issue N
```

`patchmill retro` is a new top-level command with one subcommand, `sources`.
`patchmill retro` without a known subcommand is a usage error.

The command prints the Retro source map of the newest claimed Retro. Its Retro
record names an actual Issue run end and the Run attempts that this Retro
covers. Those are all the Run attempts since the previous Retro, not only one.
The command never decides what an Issue run end is. `run-once` decides that
(`src/kernel/run-once.ts`) and writes the record with `claimRetro`. A merged end
exists on disk only from that claim on, so the command needs a claim. In the
engine of #337, the Retro step claims the Retro first and then calls this
command. The help text says this. The newest claim can be older than a newer
Issue run end that has no claim, for example when unattended Retros are off and
the maintainer dismissed the Retro offer. (A Skip in the offer claims the Retro
and records it as skipped, so it does count as a claim.) The command then shows
the older claim, and its end line names that end.

A new read-only function in `src/kernel/retro-record.ts` reads the newest
record:

```ts
export type ClaimedRetro = Pick<RetroScope, "retroId" | "runIds" | "since"> & {
  /** The end key, for example `merged-41` or `needs-info-<runId>`. */
  end: string;
};
export async function newestClaimedRetro(
  issueDir: string,
): Promise<ClaimedRetro | undefined>;
```

- **Valid record.** A record is valid when its `retro.json` can be read and
  parsed, and it has:
  - `startedAt` and `since`: strings that `Date.parse` accepts. `claimRetro`
    writes both in UTC ISO form.
  - `runIds`: a non-empty array of plain folder names. A plain name is a
    non-empty string without `/`, `\` or a control character (code points 0–31
    and 127, which include NUL), and not `.`, `..`, `retros` or `console`.
  - `end`: one of the two forms of `retroEndKey`: `merged-<N>` with a positive
    integer `N`, or `needs-info-<runId>` with a plain folder name.
  - Each run ID names a real folder of the issue, not a link or a file, or
    nothing. (Added in the implementation review, R1-2: a link would let the
    collector read files of another issue.)

  Any other record is damaged. A linked `retros/` folder or a linked
  `retro.json` is damaged too (R3-1). Before it collects, the command rejects a
  symbolic link anywhere in the covered run folders and the Console folder, and
  ignores ordinary files that are not sources (R2-2, R3-2, R3-3).

- **Which record.** The function reads every folder below `<issueDir>/retros/`.
  The newest record has the latest `startedAt`, the UTC claim time. When two
  records have the same `startedAt`, the larger folder name wins. Folder names
  alone are not used for order: `newRunId` uses local time to the second, so a
  repeated local hour can reverse the name order.
- **No claim.** When `issueDir` or `retros/` does not exist, or `retros/` has no
  folder, the result is `undefined`.
- **Damaged record.** When any record is damaged, the function rejects with
  `Damaged Retro record: <path to retro.json>`. It does not skip the record,
  because a damaged record could be the newest one, and an older record belongs
  to another Issue run end. The `since` check matters: when `since` does not
  parse, `collectRetroSources` takes every Console file, also files from before
  the claim.
- **Other errors.** When `issueDir` or `retros/` exists but cannot be listed,
  the function rejects.
- **Missing run folders.** A valid run ID whose folder no longer exists is kept.
  `collectRetroSources` finds no files for it, as it does today.
- **No writes.** The function reads only. `claimRetro` does not change.

The command first prints `Retro <retroId> covers Issue run end <end>.` and a
blank line. Then it calls `collectRetroSources({ runIds, since }, issueDir)` and
prints `renderRetroSourceMap(sources, { issueDir, since })`. This is the same
Markdown that the kernel puts into the Retro instructions. `collectRetroSources`
stays best effort: a file that cannot be read shows in the map as
`(unreadable)`, and the other files still show. The map is read now, not saved
at the claim: `collectRetroSources` takes Console files changed at or after
`since`, with no upper limit. So the map of an older claim can also list later
Console activity.

When the result is `undefined`, the command prints
`Issue #N: no Retro has been claimed.` and exits 1. When `newestClaimedRetro` or
`collectRetroSources` rejects, it prints
`Issue #N: Retro sources unavailable: <message>` and exits 1.

### `patchmill status`

```text
patchmill status [--all | --issue N]
patchmill status set --issue N <status> [--summary TEXT]
```

#### Reading in labels mode

`stateTrackingMode(config).status` gets a new kind, `{ kind: "labels" }`, for
labels mode. Labels mode reads through `LabelWorkflowState`
(`createWorkflowState`), which reads the issue labels from the forge. The
command builds the full `Host` for it with
`createHost(config, runner, repoRoot)`. The existing `host` option stays a
`BlockerHost` for the blocker lines only. Labels mode keeps no status history
and no time of change.

- `patchmill status --issue N` prints the title, `State: Open|Closed`,
  `Status: <title>`, the blocker line as in local mode, and
  `Labels mode keeps no status history.` The status comes from
  `WorkflowState.issue(N)`. Titles are `WORKFLOW_STATUS_TITLES`, as in the other
  modes, and `Untriaged` when the issue has no status label.
- `patchmill status` prints `Read from issue labels.` instead of the synced
  line. Then it prints the list of open issues with a status label, grouped as
  in the other modes, from `WorkflowState.openIssues()`. Rows have no date.
  Issues without a status label do not show. The empty text is
  `No open issues with a Patchmill status label.`
- `patchmill status --all` exits 1 with
  `patchmill status --all requires workflow.stateTracking "local" or "control-plane". Labels mode reads only open issues.`

Local and control-plane mode reading does not change, except for the `Issue #N:`
prefix on errors of `--issue N` (see Shared rules).

#### `patchmill status set`

The command records a Status change through `WorkflowState.setStatus`. It builds
the `WorkflowState` with `createWorkflowState`, so it works in all three modes.

- **Arguments.** `--issue N` is required. Exactly one status argument is
  required. Its value must be one of `WORKFLOW_STATUSES`: `inProgress`,
  `needsInfo`, `ready`, `done`, `unsuitable`. The match is exact and
  case-sensitive. `--summary TEXT` is optional and its text must not be empty
  after trimming. Flags and the status can come in any order. Each one can occur
  once. Other arguments are usage errors. A usage error for the status lists the
  valid values.
- **Order of calls.** The command first calls `WorkflowState.issue(N)`. This
  makes sure that the issue exists, and it reads the old status. Then it calls
  `setStatus(N, { status, summary? })`. It does not pass `runId`, `cost`,
  `warnings` or `question`.
- **Pull request numbers.** Issues and pull requests share numbers. The command
  must not write a status to a pull request. The issue that `issue(N)` returns
  carries the forge web URL (`url`). For an issue its path ends with
  `/issues/N`. For a pull request it ends with `/pull/N` on GitHub and
  `/pulls/N` on Forgejo. After `issue(N)`, the command checks the path of `url`.
  When the URL does not parse, or its path does not end with `/issues/N`, the
  command fails with
  `Issue #N: status not recorded: #N is not an issue (<url>).` and does not call
  `setStatus`. The check is in the command, so it works in every mode. It also
  covers a pull request that an older sync stored in the control plane or the
  local state copy as an issue. No host or kernel code changes for this.
- **Output.** On success it prints `Issue #N: <old title> -> <new title>.` to
  stdout. The titles are `WORKFLOW_STATUS_TITLES`, with `Untriaged` for an issue
  without a status. Each warning that `setStatus` returns goes to stderr as
  `Warning: <warning>`. The exit code is 0, because the status was recorded.
- **Errors.** When `issue(N)` rejects, the command prints
  `Issue #N: status not recorded: <message>` and exits 1. No Status change was
  attempted. In local mode, `issue(N)` can still have refreshed the local Issue
  copy, as every local read does. When `setStatus` rejects, the command prints
  `Issue #N: status change not confirmed: <message>` and exits 1. The words "not
  confirmed" are deliberate. A script must not read the failure as "no change",
  because a failed write can be partly done:
  - In labels mode, the first write calls `ensureLabels`, which creates every
    missing label of the catalog. On Forgejo, `setLabels` can add the new label
    and then fail to remove the old ones.
  - In control-plane mode, the server can commit the write and the response can
    then be lost.

  The script can run `patchmill status --issue N` to read the current effective
  status. That read does not show every effect of the failed write. For example,
  in labels mode it shows only the status label that wins by precedence, not
  whether an old label stayed.

- **Mode behavior.** Each mode records the change as the kernel does today:
  - Labels mode sets the status label and removes the other status labels. When
    `--summary` is given, it also posts the kernel comment. This is how labels
    mode records a Status change today, so it is in scope. The first write can
    also create missing catalog labels, as every labels mode write does today. A
    comment that fails after the label change is a warning, and the exit code
    is 0.
  - Local mode appends a Status change to the local state store.
  - Control-plane mode writes the Status change with the issue revision. A stale
    revision fails with `issue #N changed since Patchmill read it.`
- **No checks of the transition.** The command does not check whether the change
  makes sense, and it does not check for an active Run attempt. It records state
  for a workflow step. `patchmill release` keeps its own checks and its lock.

### Registration and documentation

`src/cli/main.ts` registers `cost` and `retro`. `HELP_TEXT` gets lines for
`cost` and `retro`, and the `status` line loses "(local state mode)". The help
of `patchmill status` gets the `set` usage line, and its description says that
it reads the status in every mode and records a Status change. The README
command table gets rows for the new commands and for `status set`, and the
`patchmill status` row says that it works in every mode.

### Module ownership

| Module                                    | Owns                                | Change                                                  |
| ----------------------------------------- | ----------------------------------- | ------------------------------------------------------- |
| `src/kernel/issue-cost.ts`                | Reads the cost report               | None                                                    |
| `src/kernel/run-cost-markdown.ts` (new)   | Renders the cost report as Markdown | `renderRunCostReport`, moved from `pr-cost.ts`          |
| `src/kernel/pr-cost.ts`                   | Markers and pull request upsert     | Calls `renderRunCostReport`                             |
| `src/kernel/retro-record.ts`              | Retro records and scopes            | Adds `newestClaimedRetro`. `claimRetro` does not change |
| `src/kernel/retro-sources.ts`             | Collects and renders the source map | None                                                    |
| `src/kernel/state-tracking-mode.ts`       | Mode answers                        | Labels mode `status` becomes `{ kind: "labels" }`       |
| `src/cli/commands/cost/main.ts` (new)     | `patchmill cost`                    | New                                                     |
| `src/cli/commands/retro/main.ts` (new)    | `patchmill retro sources`           | New                                                     |
| `src/cli/commands/status/labels.ts` (new) | Labels mode reading                 | New                                                     |
| `src/cli/commands/status/set.ts` (new)    | `patchmill status set`              | New                                                     |
| `src/cli/commands/status/main.ts`         | Dispatch                            | Sends `set` to `set.ts`, labels mode to `labels.ts`     |

The CLI modules hold no domain logic. They parse arguments, call one kernel
function, and print. The kernel functions stay deep: the callers do not know the
layout of run folders, session files or Retro records.

## Maintainer decisions

The maintainer made these decisions in the planning chat:

- `retro sources` shows the newest claimed Retro only. An earlier proposal took
  uncovered Run attempts first. Planning review showed that it can show Run
  attempts that only paused at a gate, which are not an Issue run end. A claim
  records an actual end, so the command shows the newest claimed Issue run end.
  A newer end without a claim does not show.
- What counts as an Issue run end does not change. A Needs Info stop stays an
  end, as in the kernel today.
- `patchmill status` and `patchmill status --issue N` both work in labels mode.
  Only `--all` stays refused there.

## Domain and architecture

This change adds commands over existing modules. It does not change the domain
model, the architecture of the kernel, or an ADR. It adds one term, **Helper
command**, to `GLOSSARY.md`, because #337 uses the idea and the term had no
entry. It is a single context.

Two seams already exist, and the commands use them:

- `WorkflowState` is the seam for the three state tracking modes. Its adapters
  are `LabelWorkflowState`, `LocalWorkflowState` and
  `ControlPlaneWorkflowState`. `status set` and labels mode reading use it, so
  they need no code for each mode.
- The command `main(args, options)` functions take `repoRoot`, `output`,
  `runner` and, for status, `host`, as `patchmill status` and
  `patchmill release` do. Tests use these options. Labels and local mode tests
  use the real `WorkflowState` adapters over a recording `gh` runner. The status
  command also takes an optional `createWorkflowState` option, the existing
  factory in `src/kernel/workflow-factory.ts`. It enters the same way as the
  existing `connectControlPlane` option, so a test can give a control-plane
  `WorkflowState` with the fake client in
  `test-support/fake-control-plane-client.ts`. No other new seam is necessary.

## Frontend design

Frontend design does not apply. The change is CLI output only.

## Proof

Tests run through the command `main` functions with a temporary repository,
`patchmill.config.json` and fixture run folders, as the current status and
release tests do.

- **Cost.**
  - Markdown output equals the section that `upsertRunCostSection` writes for
    the same report, without the markers.
  - `--json` output parses to `{ issue, rows, total }` with the fixture values.
  - An issue without a run folder exits 0 with empty stdout, or `null` for JSON,
    and the stderr note.
  - A Run attempt with sessions and no `result.json` exits 1 with
    `Issue #N: cost report unavailable:`.
  - The existing `pr-cost` tests pass without change. This proves that the
    kernel output did not change.
- **Retro sources.**
  - `newestClaimedRetro` returns `undefined` without an issue folder, without
    `retros/`, and with an empty `retros/`.
  - After two claims, it returns the `retroId`, `end`, `runIds` and `since` of
    the newer claim, which covers several Run attempts.
  - It orders by `startedAt`, not by folder name: a fixture whose newer claim
    has the smaller folder name returns the newer claim.
  - It rejects with `Damaged Retro record:` for an unparseable record, a record
    without `end`, an `end` of another form, a `since` that does not parse, and
    a run ID `../other`, also when an older valid record exists.
  - It keeps a valid run ID whose folder was removed.
  - It rejects when the issue folder exists but cannot be listed.
  - It writes no files: the `retro.json` contents are the same after the call.
  - The command prints the end line and the source map of the newest claim.
  - The command exits 1 with `Issue #N: no Retro has been claimed.` and with
    `Issue #N: Retro sources unavailable:` for a damaged record.
  - The existing `claimRetro` tests pass without change.
- **Status.**
  - In labels mode, `status --issue N` prints the status from the labels, read
    through the real `LabelWorkflowState`.
  - In labels mode, `status` lists the open issues with status labels.
  - In labels mode, `status --all` exits 1.
  - `status --issue N` errors carry the `Issue #N:` prefix in each mode.
  - `status set` records the change in local mode (store), labels mode (the
    `gh issue edit` label call, and the `gh api` comment POST with `--summary`),
    and control-plane mode (fake client write).
  - `status set` rejects an unknown status and an empty summary.
  - `status set` for a pull request number exits 1 with
    `Issue #N: status not recorded: #N is not an issue`, and no Status change is
    written: in labels mode the recording runner sees no label or comment call,
    and in control-plane mode a stored row with a `/pulls/N` URL gets no write.
  - `status set` exits 1 with `status change not confirmed` after a lost
    control-plane response, and the fake client holds the change.
- **CLI.** The real `bin/patchmill.ts` prints the help of `cost` and `retro`, as
  the existing registration test of `run-once` and `release` does.

## Companion artifacts

- `GLOSSARY.md`: [Helper command](../../GLOSSARY.md)

## Visual explanation

Each Helper command is a thin CLI module over kernel functions. The kernel keeps
calling the same functions.

```mermaid
flowchart LR
  subgraph CLI["Helper commands (new)"]
    cost["patchmill cost"]
    retro["patchmill retro sources"]
    status["patchmill status [--issue N]"]
    set["patchmill status set"]
  end
  subgraph Kernel["Kernel functions"]
    read["readIssueCostReport"]
    render["renderRunCostReport (moved)"]
    scope["newestClaimedRetro (new, read-only)"]
    collect["collectRetroSources + renderRetroSourceMap"]
    ws["WorkflowState: issue / openIssues / setStatus"]
  end
  subgraph Existing["Existing kernel callers"]
    pr["publishIssueCost / upsertRunCostSection"]
    claim["claimRetro + retroInstructions"]
    runonce["run-once, release"]
  end
  cost --> read
  cost --> render
  pr --> read
  pr --> render
  retro --> scope
  retro --> collect
  claim --> collect
  claim -. writes the record that it reads .- scope
  status -- "labels mode only" --> ws
  set --> ws
  runonce --> ws
```

How `newestClaimedRetro` reads the newest claim:

```text
newestClaimedRetro(issueDir)
  folders = folders below <issueDir>/retros/ (missing folder: none)
  if folders is empty
    return undefined
  records = parse <folder>/retro.json for each folder
  if a record is unreadable, or has a bad startedAt, since, runIds or end
    reject "Damaged Retro record: <path>"
  newest = record with the latest startedAt (tie: larger folder name)
  return { retroId: newest folder, end, runIds, since }
```

## Planning review

### Review 1, pass 1: combined spec and plan review

- Scope: the spec and the plan
  `docs/plans/2026-12-18-issue-496-add-patchmill-helper-commands-for-cost-retro-sou-plan.md`
  together, with the `GLOSSARY.md` entry **Helper command**.
- Reviewer: `reviewer` agent, model `openai-codex/gpt-6.2-sol` (configured user
  override, not passed), thinking `xhigh`. Base revision
  `5ec04de45ad8983891a7dfc73fac3d3b0b4b434c`.
- Reviewed body SHA-256: spec
  `7ae4cfecb2120806224b1bc12dc12bc99aab54592dcde6102b40b539f3aeca6b`, plan
  `8163f63b8370d04caba2359d0ece3fc24f30b2ecf934ee12bb0b743cebc84824`.
- Survey: thin CLI modules over the existing kernel functions fit;
  `WorkflowState` is the seam for the three modes; extracting the cost renderer
  earns its keep.
- Findings:
  - B1 (blocker): a pause also writes `result.json`, so "uncovered runs" is not
    an Issue run end; the corrupt-record test expected the wrong scope.
    Accepted, then replaced by the maintainer decision in review 3.
  - B2 (blocker): listing failures read as no data. Accepted: an unlistable
    issue folder rejects.
  - B3 (blocker): `status --issue N` errors did not name the issue. Accepted:
    `Issue #N:` prefix in all modes, no double prefix.
  - B4 (blocker): `status not recorded` was unsafe after partial writes.
    Accepted: `status change not confirmed` for `setStatus` failures.
  - B5 (blocker): host wiring and the comment assertion did not match the
    adapters. Accepted: full `Host` via `createHost`; `gh api` POST assertion.
  - B6 (blocker): fallback run IDs were not validated. Accepted.
  - S1 to S3 (suggestions): registration tests through `bin/patchmill.ts`, the
    main checkout as working directory, visual edges. Accepted.
- Confirmation: B2, B3, B6 resolved. B1 not resolved (contract mismatch with
  "newest Issue run end"); B4 wording ("Nothing was written") and B5 (labels
  list stub) not resolved. Outcome: `blocked`. The maintainer chose the newest
  claimed Retro for `retro sources` and asked for the fixes and a new review.

### Review 2, pass 1: combined spec and plan review

- Scope, reviewer, model, and base: as in review 1.
- Reviewed body SHA-256: spec
  `6d82ec288e840907ef5e7b08217bc83ac00522b91fdf9b7c0ba74a63caed15b1`, plan
  `3b049be0d263c9eb8b106b97b8fe79b68a37fa1ff86c65c102d9018d51017554`.
- Survey: `claimRetro` owns the persisted scope; a read-only reader in
  `retro-record.ts` keeps the record layout out of the CLI.
- Findings:
  - R1 (blocker): folder-name order is not claim order (`newRunId` uses local
    time). Accepted: order by UTC `startedAt`, tie by folder name.
  - R2 (blocker): a non-timestamp `since` or a free-form `end` passed. Accepted:
    strict validation; any damaged record rejects, no fallback.
  - R3 (blocker): a Forgejo pull request number could reach a label write.
    Accepted: see the confirmation.
  - S1 to S3 (suggestions): compare `retro.json` contents, explain an older
    claim, update the status command help. Accepted.
- Confirmation: R1 resolved. R2 not resolved (NUL in run IDs). R3 not resolved
  for stored control-plane rows. A new contradiction in the decisions section.
  Outcome: `blocked`.

### Additional confirmation passes outside the bound

After review 2 was blocked, the planner made more corrections and ran two more
scoped confirmations without asking the maintainer first. The skill allows one
confirmation per review, so these passes needed a maintainer ruling.

- Corrections: plain names exclude control characters; the Forgejo `viewIssue`
  change was dropped, and `status set` checks that the issue URL path ends with
  `/issues/N` in every mode; the decisions section says "newest claimed end";
  the map is live, not a snapshot. Then: an unparseable URL takes the same
  rejection.
- Pass A (spec
  `e3dd709c05e482c2d22b5f1a218373a69babcaffee80f7deacd25ac9112fda62`, plan
  `6b68bdca887d0abc294ae19e34eb4aa65433a17737d744a32e900418e932d8c3`): R2, R3
  and the contradiction resolved; new R4: an empty URL threw a bare
  `Invalid URL`.
- Pass B (spec
  `184ddc724f460d964319f423a7010a96c4c31822ddbb56cee490d86c17142806`, plan
  `20b8c809403f86e680a687c9bf36ffa0d44ccd9e7743cfcb21455ee096d03c3e`): R4
  resolved, no new blocker.
- Inspection limits: the commands are not implemented; no live forge writes.
- Maintainer ruling: the maintainer accepted passes A and B as the confirmation
  of review 2.
- Final body SHA-256: spec
  `184ddc724f460d964319f423a7010a96c4c31822ddbb56cee490d86c17142806`, plan
  `20b8c809403f86e680a687c9bf36ffa0d44ccd9e7743cfcb21455ee096d03c3e`; the plan
  was compared with spec
  `184ddc724f460d964319f423a7010a96c4c31822ddbb56cee490d86c17142806`.
- Outcome: `ready`.
