# Adopt the pi-subagents 0.91.0 tool split

Issue: [#549](https://github.com/rochecompaan/patchmill/issues/549).

## Intent

pi-subagents 0.91.0 replaces the one `subagent` tool with nine tools. It also
writes the usage of each child into the parent session in a new way. Patchmill
still tells agents to use the removed tools, and it reads the new sessions
incorrectly. This change makes the instructions, the session readers, and the
usage totals correct for 0.91, and keeps 0.90 sessions readable.

## Current state

- The dependency part is done. #547 was merged on 2026-12-24, so `main` and this
  branch already pin 0.91.0 in `package.json`, both lock files, and the Nix
  hash. The issue text says that this work supersedes #547. That is no longer
  true: there is nothing to close, and no version change to make.
- Because #547 is merged, `main` is broken today. Workers are told to call
  `bg_wait`, which does not exist.
- The cost of a real 0.91 run is wrong. The Console folder of issue #336 has
  five reviewer child sessions that cost $4.02. Patchmill reports $10.90,
  because it counts the new usage rows and the child sessions.
- The same run shows a second error, which is older than 0.91. In
  `sessions/<n>/`, the parent file is named `session.jsonl`. `matchesFile`
  compares path endings, so this name matches each child path that ends in
  `/run-0/session.jsonl`. `readSessionUsage` then treats the children as already
  counted. With the new tool names alone, the three reviewers of that session
  ($2.87) would disappear from the phase cost.

## Goals

- No live instruction names a removed tool or a removed call shape.
- Each child counts once in the cost reports and in the Event ledger.
- A finished, stopped, or answered child is seen as such in 0.91 sessions.
- 0.90 sessions and existing ledger facts keep their meaning.
- A later rename of a tool that Patchmill uses fails a test.

## Non-goals

- No correction of usage that is already in an Event ledger. The ledger is
  append-only. A foreground child that was recorded twice between the merge of
  #547 and this change stays recorded twice.
- No change to the Console planning projection. It drops the new usage rows, but
  it keeps the tool results that hold the same children.
- No use of `subagent_workflow` or `subagent_steer` in Patchmill skills.
- No change to `docs/specs`, `docs/plans`, `docs/mockups`, or `CHANGELOG.md`.
  They are history.

## What 0.91 writes

Checked in the installed package and in the real sessions of issue #336.

- When a wait or a foreground call returns a child, pi-subagents first appends a
  row for that child:
  `{"type":"usage","kind":"subagent","provider","model","usage","note":"<agent> <runId>"}`.
  The tool result follows, and its `details` hold the same child with the same
  usage.
- A child without a known `provider/model` gets no row. Its usage stays on the
  tool result.
- A child that is delivered only by a `subagent-notify` message gets no row.
- A repeated wait writes only usage that an earlier wait did not write.
- A background launch still returns `details.asyncId`. A resume does too, now
  from `subagent_resume`.
- `subagent_stop` takes `ids`, a list. An ID can be a prefix.
- `subagent_reply` returns `details.replyTo`, as `subagent_supervisor` did.

In this spec, a **child usage row** is a row with `type: "usage"` and
`kind: "subagent"`. A **child entry** is a child in `details.results` or
`details.completions[].results`.

## Design

### Instructions

| Old                                 | New                                      |
| ----------------------------------- | ---------------------------------------- |
| `bg_wait({ id, … })`                | `subagent_wait({ id, … })`, same fields  |
| `subagent_supervisor` (answer)      | `subagent_reply({ replyTo, message })`   |
| `subagent_supervisor` (list)        | `subagent_status({})`                    |
| `subagent({ action: "stop", id })`  | `subagent_stop({ ids: ["<run id>"] })`   |
| `subagent({ action: "resume", … })` | `subagent_resume({ id, message })`       |
| `subagent({ action: "models", … })` | `subagent_agents({ agent: "reviewer" })` |

This applies to the wait rule in `src/kernel/envelope.ts` and its two fixtures,
the prompt guidelines in `src/console/tools.ts`, and the skills
`patchmill-implementation`, `pr-review-loop`, and `patchmill-frontend-review`.
`npm run skills:sync` updates the installed copies.

### Reviewer model

This answers the open question of the issue. `subagent_agents({ agent })` does
report the configured model, after overrides. It prints `Model: <provider/id>`
and `Thinking: <level>`. Two things are missing compared to the old action: it
does not say when a model is unavailable, and it does not name the session
model. Patchmill does not need to resolve the model itself. The rule in
`references/agent-notes.md` becomes:

- A `Model:` line means that the reviewer has a configured model. Dispatch
  without `model`.
- No `Model:` line means that no model is configured.
- If the launch fails because the configured model is not available, do not
  choose another model. Ask the author. When nobody can answer, use the session
  model, which `printf '%s/%s\n' "$PI_PROVIDER" "$PI_MODEL"` prints, and say so
  in the result.
- To pass another allowed model, copy its exact `provider/id` from the project
  rules, or from that command. Never compose an ID.

### Worker agent file

The `tools:` line of the implementation worker becomes
`read, grep, find, ls, bash, edit, write, subagent`. In 0.91, `subagent` in an
agent file gives all nine tools by default. A disabled feature or a capability
ceiling can remove some.

`patchmill doctor` gets a `worker` check. It compares
`agents/patchmill-implementation.md` with the text that Patchmill writes. Both
written forms are correct: the form without skill paths from `init`, and the
form with skill paths from the Console. A missing or different file is a
warning, not a failure, because each Console start and each web session writes
the file again. `doctor --fix` writes the Console form.

### Reviewer role check

`FORBIDDEN_TOOLS` becomes `edit`, `write`, and each name in a new constant,
`SUBAGENT_TOOLS`, the nine tools of 0.91. `subagent_wait` is the exception:
pi-subagents gives it to children that cannot start agents, and it cannot
delegate. The check therefore allows it.

### pi-subagents config check

0.91 refuses to load when its `config.json` has `toolActivation`,
`toolDescriptionMode`, or `waitTool`. Then no run can use subagents. `doctor`
gets a `subagent config` check that fails and names the file and the keys. It
does not remove the keys, because the file belongs to the user.

### Supervisor answers

`ConsoleController.onSupervisorToolResult` accepts `subagent_reply`. It no
longer accepts `subagent_supervisor`: this is a live event, and the installed
version cannot send the old name.

### Unfinished runs

`unfinishedRuns` reads old and new names:

- `subagent_wait` works as `bg_wait` does.
- `subagent_stop` ends each run that one of its `ids` names, in full or as a
  prefix. A call with `childId` or `drain` ends no run: it stops one child, or
  lets the run finish. This includes `interrupt: true`, because a paused run is
  not running.
- `subagent_resume` starts a run, as `subagent` with `action: "resume"` does. It
  takes the agent name from the run that it resumes.

### Usage: count the child, not the copy

A child usage row is a copy of a child entry. Both readers therefore use the row
only when there is no better evidence of the same run.

Two IDs are needed, because a completion of run `R` can hold a child with its
own run ID `C`:

- The **delivery ID** is the completion's run ID, or else `details.runId`, or
  else the entry's run ID. With the child index, it identifies a repeated entry.
- The **attribution ID** is the entry's run ID, or else the completion's run ID,
  or else `details.runId`. This is the ID that pi-subagents writes in the `note`
  of the row. It connects a row to its entry.

**Cost reports** (`readSessionUsage`):

1. A child session file below the directory counts.
2. Otherwise the child entry counts, once for each delivery ID and child index.
   When a later wait repeats the entry, the last one counts, because an entry
   holds the total usage of the child so far.
3. A child usage row counts only when no child entry has its run as attribution
   ID, and no child session folder has its name.

Case 3 is real: a session can end after the row and before the tool result. Two
more rules make it safe:

- **Transcripts.** A file `subagent-artifacts/<runId>_…_transcript.jsonl` is a
  copy of a child session. Today only a tool result shows this. Without the
  result, the file name shows it: the transcript does not count when a child
  session folder, a child entry, or a child usage row has its run ID. A
  transcript that is the only evidence still counts, as today.
- **Later sessions.** The issue cost report reads the sessions of all Run
  attempts in order. An attributed child or a row does not count when an earlier
  session already counted usage with its attribution ID from the other kind of
  evidence. A row also does not count when an earlier session counted a row of
  the run. Children of one session never hide each other this way, because
  parallel children can share a run ID.

**The Event ledger** (`src/usage/`). The recorder first selects one form for
each background run, and then checks each child of that form.

_Select the form._ The first that applies:

1. Another source holds the completion or the child file of the run: add
   nothing, as today.
2. This source holds the completion or the child file of the run: keep that
   form, as today.
3. The completion.
4. The child file, but only when the ledger holds no row of the run.
5. The child usage rows, as a new form with the file name `async/<runId>/rows`.
   `<runId>` is the attribution ID. This name lets a later Run attempt see that
   the child is recorded, also after a restart. A row counts only when no
   completion in the source has an entry with its attribution ID.

_Check each child._ A child is **attributed** when it has a known
`provider/model`. pi-subagents writes a row only for an attributed child. The
usage of the other children stays on the tool result. So the two kinds have
different evidence, and one never proves that the other is recorded:

- An attributed child is already recorded when the ledger holds a row with its
  attribution ID: an `async/<runId>/rows` fact from any source, or a row of this
  source under its old key.
- A child that is not attributed is already recorded when the ledger holds,
  under its old key, the usage of a tool result of this source that returned it.

The recorder drops a child that is already recorded and adds the others. A row
in the `rows` form is dropped when this source holds it under its old key, or
when another source holds a `rows` fact with its attribution ID.

An **old key** is the key from before this change. That code does not know
`subagent_wait`, so it recorded the rows and the rest on the wait result as
usage of the parent. In a Console planning session it recorded only the rest,
because the planning projection drops the rows. The check for each child then
adds the attributed children that are missing.

A run with rows is not reported as `async-usage-not-found`. For a foreground
run, the child entry counts, and the row counts only without an entry.

The set of tools with child entries becomes `subagent`, `subagent_wait`,
`subagent_resume`, `subagent_workflow`, and the old `bg_wait`.

**Known limits.** Ledger facts cannot change, and each case needs an unusual
order of events:

- A fact from before this change does not hold the run ID. If a later Run
  attempt waits for a run that an earlier attempt recorded that way, the run is
  recorded again.
- A source from before this change can hold a foreground result of
  `subagent_workflow` or `subagent_resume`. A second read records its children
  again. Patchmill skills do not make such calls.
- A completion `R` with a child `C` is recorded, and a later Run attempt ends
  after the row of `C` and before the result. Nothing in that attempt connects
  `C` to `R`, so the child is recorded again. Only workflows give a child its
  own run ID, and Patchmill skills do not use them.
- A session ends between the rows of two children with the same run ID. When the
  completion arrives later, the second child is not added.
- The ledger keeps the first completion of a run, as it does today. If a later
  completion of the same run has more usage, the increase is not recorded. A
  resumed run gets a new run ID, so this does not affect a resume.
- If a reader sees an increase only as a row, because the session ended before
  the second result, the increase is not counted.
- If the recorder reads a live session between a foreground row and its tool
  result, the child is recorded twice.

### Path matching

`matchesFile` keeps the match by path ending, which moved and archived runs
need. For a file named `session.jsonl` at the top of the walked directory, only
the exact path matches. That name is the same for every child, so its ending
proves nothing.

### Dependency contract

`SUBAGENT_TOOLS` lives in `src/pi/subagent-tools.ts`. A contract test compares
it with `SUBAGENT_TOOL_NAMES` of the installed package. The package does not
export that name, so the test reads `src/shared/tool-call.js` below the package
root. A second test looks for backtick or call-form tool names (`subagent_*`,
`bg_wait`) in the envelope, the Console tool text, and `skills/`. Each must be a
real tool. `subagent_supervisor_request` is a message type and is allowed.
Together these tests would have failed on #547.

`SubagentsClient` sends `timeoutMs` in place of its alias `maxRuntimeMs`.

## Visual explanation

How one background child of a 0.91 session is counted:

```mermaid
flowchart TD
  C[Child returns from subagent_wait] --> F[Child session file]
  C --> E[Child entry in the tool result]
  C --> R[Child usage row]
  F & E & R --> cost
  F & E & R --> ledger
  subgraph cost [Cost report]
    direction TB
    F1{File below the directory?} -- yes --> CF[Count the file]
    F1 -- no --> E1{Child entry?}
    E1 -- yes --> CE[Count the entry]
    E1 -- no --> CR[Count the row]
  end
  subgraph ledger [Event ledger]
    direction TB
    H{Completion or file of the run in the ledger?} -- yes --> HF[Keep the held form]
    H -- no --> L1{Completion, then child file?}
    L1 -- yes --> L2{This child already recorded from its row or tool result?}
    L2 -- yes --> LN[Drop this child]
    L2 -- no --> LC[Record this child]
    L1 -- no --> LR[Record the rows]
  end
```

## Architecture and domain

- `src/kernel/pi-usage-records.ts` owns the shape of a session row. It learns
  the child usage row and the run ID of a child entry. Its callers do not parse
  `note` or `details`.
- `src/kernel/pi-cost.ts` and `src/usage/` own their counting rules. The ledger
  must also respect what it already holds, so the rules are not merged.
- `src/pi/subagent-tools.ts` is the one place that lists tool names. No new seam
  or adapter is needed.
- The glossary has no term that changes. "Child usage row" is a file format
  detail, so it stays in this spec and in code comments. No ADR is needed: the
  repository has no ADR folder, and each decision here is easy to reverse.
- Frontend design does not apply. No page changes.

## Errors

- A child usage row without a usable `note` has no run ID. It counts, because
  nothing shows that it is a copy.
- A child usage row with broken numbers follows the existing rules: the cost
  reports ignore it, and the ledger records a Usage-data fault. When a better
  form of the same run counts, the row is only a copy, so a broken row then
  gives no fault.
- A `config.json` that is not valid JSON fails the `subagent config` check. A
  missing file passes.

## Testing

- 0.91 fixtures cut from the real issue #336 sessions: a foreground child, a
  background child, a wait that repeats, and a row without a tool result.
- Cost reports: totals equal the children, with and without child files below
  the directory, and with a parent named `session.jsonl`; a session without its
  tool result, with and without a transcript; a row in one Run attempt and the
  result in the next.
- Ledger: an entry wins over its row; a held form wins over an entry; each child
  of a completion is checked alone, against `rows` facts and against facts from
  before this change; a broken row gives a fault only when it is the only
  evidence.
- Both readers: a completion whose child has its own run ID.
- Unfinished runs, supervisor answers, doctor checks, and the contract tests.
- All existing 0.90 tests pass without changes to their expected values.
- Skill text is checked by the contract test, `npm run skills:check`, and
  `npm run lint`, not by tests of its wording.

## Acceptance criteria

- `git grep` finds no `bg_wait`, `subagent_supervisor` tool, `subagents_enable`,
  or `subagent({ action: … })` in live instructions. The names stay in the
  parsers and tests that read 0.90 sessions, and in history documents.
- The issue #336 Console folder reports $4.02 for `gpt-6.3-astra`, and its
  second session reports $2.87.
- `npm test`, `npm run lint`, `npm run skills:check`,
  `nix build --accept-flake-config --no-link .#patchmill`, and
  `nix flake check --accept-flake-config` pass.

## Planning review

### Review 1

- **Scope:** the specification and the implementation plan of issue #549,
  together.
- **Reviewer:** agent `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking
  `medium`, the configured model. Base revision
  `4cb011ba3d687667ae02a6dcdca70973a07a6d97`.
- **Reviewed body SHA-256:** specification
  `a88a3352d6165f9d27436bd0868c3861afdd7424c822003d9a8d047b66836040`, plan
  `8ca9579553aa815ab7035b579cc93fc968314783d4b82ff000cb5a8cdba412ec`.
- **Survey:** module ownership is sound, and no new adapter is needed. The
  dependency state, the row format, and the #336 costs were confirmed.
- **Findings:**
  - B1, one run ID for two purposes: accepted. Delivery ID and attribution ID.
  - B2, a row does not show ownership to a later attempt: accepted. The `rows`
    form.
  - B3, old usage on the tool result is not considered: accepted. Old keys.
  - B4, partial and repeated evidence: accepted for cost reports (the last entry
    counts). For the ledger, a known limit: facts cannot change. Partial
    coverage of one result: rejected, because `attributeChildUsage` writes a row
    only for a child whose entry has usage in the same result.
  - B5, conflict with an exact 0.90 test: accepted. `childRunId` only when it
    differs.
  - B6, no Nix build: accepted.
  - S1 to S4: accepted.
- **Confirmation:** B1, B4, B5, and B6 resolved. B2 and B3 remained: ownership
  was checked for each run and not for each child. Body SHA-256 then:
  specification
  `49e1902e8be645f9bf3acd201b72f9dce6ae3b44a3905303e33341f1602f1fca`, plan
  `3d7f0e1471afc06b166850e2f95c38b464c858c9e3660c8a588e548199c79018`.
- **Inspection limits:** read-only. No tests, builds, or real ledger.
- **Outcome:** `blocked`. The maintainer decided to fix both findings. The
  ledger rule now checks each child, and a new review followed.

### Review 2

- **Scope, reviewer, and base revision:** as in review 1.
- **Reviewed body SHA-256:** specification
  `780ade70a010999607189cc9493397356053ba14af9f345b97b128ed62093daf`, plan
  `10311c266347b4bd17da417a72cac276c6b4a22a584554508494eea83a6fd582`.
- **Survey:** the ledger rule for each child closes the two open findings of
  review 1 in the traced cases. Both visual explanations agree with the text.
- **Findings:**
  - B1, a transcript counts when its tool result is missing: accepted. The file
    name identifies the transcript.
  - B2, the cost report has no link between a row and a later result: accepted.
    Run keys in `seen`.
  - S1, some tests already pass on the base: accepted. The plan names them.
  - S2, "all nine tools" is only the default: accepted.
- **Confirmation:** all four resolved, no blocker. One new suggestion, S3, name
  nested transcript folders: accepted. The plan got one phrase and one test case
  for it after the confirmation.
- **Inspection limits:** read-only. No tests or builds. Not each upstream mode
  was examined.
- **Final body SHA-256:** specification
  `b9c58a9092b5c35dc8c0ee70957ca76c4212d6fa832841e50c618134cf71800a`, plan
  `ee3e09e8936ef8215c4a5fec324394a8113527787a08c8c7c764ea8bc0ec6762`.
- **Outcome:** `ready`.
