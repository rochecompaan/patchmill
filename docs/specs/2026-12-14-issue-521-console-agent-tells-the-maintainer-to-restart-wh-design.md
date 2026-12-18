# Make the Guidance wait visible to the Console agent

Issue: [#521](https://github.com/rochecompaan/patchmill/issues/521)

## Intent

In an Interactive Issue run, the implementation worker can stop with
`needs-input`. The run does not end. The kernel waits in `workerGuidance`
(`src/kernel/interactive-loop.ts`) for the maintainer's answer. The Console
agent sends that answer with `patchmill_confirm_block_guidance`, and the same
worker resumes in the same run.

The Console agent does not know this. It tells the maintainer to quit and start
a new run with `patchmill run-once --interactive --issue N`. Each restart costs
a new run. A restart before the answer is on the issue stops again at once with
the same question.

This change tells the Console agent, in each place it looks, that the run waits
for an answer and how to send it.

## Current behavior

- `run-once.ts` calls `workerGuidance` with `snapshot.wait("blocked")`. The run
  snapshot then has `state: "blocked"`. The status bar shows the bare word
  `blocked` (`progressLabel` in `src/console/run-status.ts`).
- `ConsoleController.awaitGuidance` (`src/console/controller.ts`) posts only the
  worker's summary as a `patchmill` message, with `triggerTurn: true`.
- `ConsoleController.status()` sets `waiting` only from `awaitContinue`, so for
  gate and review waits only. During a Guidance wait, `patchmill_run_status`
  shows neither `waiting` nor `ended`.
- `patchmill_confirm_block_guidance` (`src/console/tools.ts`) has a one-line
  description and no `promptGuidelines`.
- The last `promptGuidelines` line of `patchmill_continue_issue_run` says "For a
  stopped or failed run: quit, and run
  `patchmill run-once --interactive --issue <N>`". Nothing limits it to an ended
  run.
- `ConsoleController.continueRun` returns "No Issue run is waiting for a merge."
  during a Guidance wait. This text gives the agent no next step.
- The resume path already works. `confirmGuidance` resolves the pending answer.
  The kernel then calls `resumeImplementation`, and the worker launcher resumes
  the previous worker (`src/console/worker-launcher.ts`).
- The end-of-run texts in `src/console/run-end.ts` go out only after the run
  settles. Each starts with "Issue #N run ended".

## Goals

- During a Guidance wait, `patchmill_run_status` shows the wait, with the
  worker's question.
- The message for a blocked worker says that the run waits for the maintainer's
  answer. It says that the agent sends the answer with
  `patchmill_confirm_block_guidance`.
- `patchmill_confirm_block_guidance` has prompt guidelines: discuss the question
  with the maintainer, then submit the agreed answer with this tool. Do not tell
  the maintainer to quit or to start a new run during a Guidance wait.
- The "quit and run `patchmill run-once --interactive`" advice applies only to a
  run whose status has `ended`.
- After the agent submits guidance, the worker resumes in the same run and the
  same Console session. This behavior exists. The change keeps it.

## Non-goals

- Restart of a run that really ended. Issue #522 covers that.
- Changes to the kernel's Guidance wait flow, to `workerGuidance`, or to the
  worker resume.
- Changes to the end-of-run texts in `run-end.ts`. They go out only after the
  run ends, and they say so.

## Anti-goals

- The kernel's `Wait` type must not get a guidance kind. `awaitContinue` takes a
  `Wait`. A guidance kind there lets a caller pass a Guidance wait to a merge
  continuation.
- The Console agent must not send guidance without the maintainer's
  confirmation. The confirm dialog of the tool stays.

## Approaches

1. **Console-local wait kind (chosen).** `ConsoleStatus.waiting` takes a new
   console type: the kernel `Wait`, or a guidance wait with the question.
   `awaitGuidance` sets it, and a confirm or a shutdown clears it. The kernel
   types stay the same.
2. **Add `guidance` to the kernel `Wait` union.** This needs fewer types, but
   `awaitContinue(wait: Wait)` then accepts a kind that it must never get.
   Rejected for that reason.
3. **Prompt text only.** Add guidelines and a better message, but no status
   change. This is cheaper, but it fails the status requirement. The agent also
   loses the wait when the message scrolls out of its context. Rejected.

The maintainer approved approach 1 in the planning chat.

## Design

### Status of a Guidance wait

`src/console/controller.ts` exports a new type:

```ts
export type GuidanceWait = {
  kind: "guidance";
  question: string;
  message: string;
};
export type ConsoleWait = Wait | GuidanceWait;
```

`ConsoleStatus.waiting` changes from `Wait` to `ConsoleWait`. The controller
field `waiting` changes the same way.

- `awaitGuidance(summary)` sets `waiting` to a `GuidanceWait`. `question` is
  `summary`, unchanged. `message` is the posted message (next section).
- `confirmGuidance(text)` clears `waiting` before it resolves the answer.
- `close()` already clears `waiting`. It also covers a Guidance wait.
- `continueRun()` clears `waiting` only for a merge continuation. A Guidance
  wait stays set when the agent calls `patchmill_continue_issue_run` by mistake.

The order of `awaitGuidance` and `awaitContinue` never overlaps, because the
kernel awaits each one before it continues. One `waiting` field is enough.

### The blocked-worker message

`awaitGuidance` posts this message, with `triggerTurn: true`, as today:

```text
The implementation worker for issue #<N> is blocked and needs an answer. The Issue run is still open. It waits for the answer.

Question from the worker:
<summary>

Next: discuss the question with the maintainer. Then send the agreed answer with `patchmill_confirm_block_guidance`. The worker then resumes in this run. Do not tell the maintainer to quit or to start a new run.
```

`<N>` comes from the current snapshot. Without a snapshot, the first sentence is
"The implementation worker is blocked and needs an answer." `reportNext` gets
the same message.

### Tool guidelines

`patchmill_confirm_block_guidance` gets these `promptGuidelines`:

- "When a Patchmill message says that the implementation worker is blocked, or
  `patchmill_run_status` shows `waiting.kind` `guidance`, the Issue run is still
  open. It waits for the maintainer's answer. The latest `patchmill_run_status`
  wins over an older message: without `waiting.kind` `guidance`, the wait is
  over."
- "Discuss the worker's question with the maintainer. Then send the agreed
  answer with `patchmill_confirm_block_guidance`. The worker resumes in the same
  run and the same session."
- "During a Guidance wait, never tell the maintainer to quit, to restart, or to
  run `patchmill run-once`. The run has not ended."

The tool description becomes "Send the maintainer's agreed answer to the blocked
implementation worker. The worker resumes in the same Issue run."

After a confirmed send, `confirmGuidance` returns "Guidance submitted. The
worker resumes in this Issue run." The text without a block stays "No worker is
blocked."

The last guideline of `patchmill_continue_issue_run` changes to: "After the fix,
tell the maintainer the next step. For a run whose `patchmill_run_status` has
`ended` with a stop or a failure: quit, and run
`patchmill run-once --interactive --issue <N>`. For a cleanup that did not
finish: Patchmill tries cleanup again at its next run start."

### Continue during a Guidance wait

When `continueRun()` has no merge continuation and a Guidance wait is open, it
returns: "The Issue run waits for an answer to the worker's question, not for a
merge. Discuss the question with the maintainer, then send the answer with
`patchmill_confirm_block_guidance`." Otherwise it returns the current text.

### Status bar

`labels.blocked` in `src/console/run-status.ts` changes from `blocked` to
`blocked — answer the worker's question`. The status bar then tells the
maintainer that the run waits, like the review-wait label does.

### What stays hidden

The Console agent sees only `ConsoleStatus` and the tool texts. The resolver
functions, the message formatter, and the order of clear-then-resolve stay
private to `ConsoleController`. Tests read the message from the recorded Pi post
and from `status()`.

## Domain and architecture

This change adds no module, seam, or adapter. It widens one console type and
changes texts. Codebase design does not apply.

The domain term **Guidance wait** is new. It names the wait that this issue
calls a "guidance wait", and it pairs with the existing **Review wait**. The
**Console agent** entry now names its Guidance wait role. Both changes are in
`GLOSSARY.md`. No ADR applies.

## Frontend design

Frontend design does not apply. The status bar label is shared status text. The
terminal shows it. The Web session copies the same `setStatus` text into its
live session header, and the issue page shows it as the composer hint of an idle
Web session (`src/web/session/web-session.ts`, `web/state.js`). Only the words
change. No layout, style, or interaction changes.

## Proof

Tests in `src/console/controller.test.ts` and `src/console/run-status.test.ts`:

- During a Guidance wait, `status().waiting` is the `GuidanceWait` with the
  worker's question. After a confirm, `waiting` is absent. After a shutdown,
  `waiting` is absent.
- The posted message contains the issue number, the question, and
  `patchmill_confirm_block_guidance`. Without a snapshot, it contains no
  `#undefined`.
- `status().waiting.message` is the posted message.
- `continueRun()` during a Guidance wait returns the guidance pointer and leaves
  the wait open. A later confirm still resolves the answer.
- A confirmed send returns the new confirmation text. The answer still goes to
  the pending `awaitGuidance` promise.
- The `blocked` snapshot label is the new label. The wide-character truncation
  tests use a fixed short label, so the new label does not change them.

The guideline texts and the message wording get no exact-text tests. The test
value gate excludes static text. A final read-through of the diff makes sure
that:

- the posted message in `ConsoleController.awaitGuidance` says that the run is
  still open and waits for the maintainer's answer, and names
  `patchmill_confirm_block_guidance`;
- the tool guidelines match this spec; and
- no text tells the agent to quit or restart while a run waits.

## Companion artifacts

- `GLOSSARY.md`: [Guidance wait and Console agent](../../GLOSSARY.md)

## Visual explanation

The diagram shows what the Console agent sees during a Guidance wait, before and
after this change.

```mermaid
sequenceDiagram
    participant Kernel as Kernel (workerGuidance)
    participant Ctl as ConsoleController
    participant Agent as Console agent
    participant M as Maintainer
    Kernel->>Ctl: awaitGuidance(question)
    Ctl->>Ctl: waiting = {kind: "guidance", question}
    Ctl->>Agent: "Worker is blocked. Run is open. Send answer with patchmill_confirm_block_guidance."
    Agent->>M: discusses the question
    M->>Agent: agreed answer
    Agent->>M: confirm dialog "Send guidance to the worker?"
    M->>Agent: confirms
    Agent->>Ctl: confirmGuidance(answer)
    Ctl->>Ctl: waiting cleared
    Ctl->>Kernel: {kind: "guidance", text}
    Kernel->>Ctl: resumeImplementation (same worker, same run)
```

```diff
 patchmill_run_status during a Guidance wait
 {
   "snapshot": { "state": "blocked", ... },
+  "waiting": { "kind": "guidance", "question": "...", "message": "..." },
   "worker"?: { ... }   (optional: a finished worker is not active)
 }
```

## Planning review

### Pass 1: combined spec and plan review

- Scope: this spec, combined with the plan
  `docs/plans/2026-12-14-issue-521-console-agent-tells-the-maintainer-to-restart-wh-plan.md`
  and the `GLOSSARY.md` companion.
- Reviewer: `reviewer` agent, model `openai-codex/gpt-6.2-sol` (configured
  override), thinking `xhigh`. Base revision
  `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`.
- Reviewed body SHA-256: not recorded for the first draft. The confirmation
  reviewed the corrected body.
- Survey: the console-local `GuidanceWait` fits the source. The kernel already
  separates `Wait`/`awaitContinue` from `BlockAnswer`/`awaitGuidance`
  (`src/kernel/human-channel.ts`). The resume path stays in the same run and
  worker (`src/kernel/run-once.ts`, `src/console/worker-launcher.ts`).
  `run-end.ts` can stay unchanged. No ADR applies.
- Findings:
  - B1 (plan, blocker): the wide-character tests in
    `src/console/run-status.test.ts` use a `blocked` snapshot and break with the
    new label. Accepted: plan Task 2 moves them to a fixed `StatusLine` label;
    Proof notes it.
  - B2 (spec and plan, blocker): nothing checked that the posted message says
    that the run is open and waits. Accepted: Proof and plan Task 3 add a
    read-through of the `awaitGuidance` message and the tool texts.
  - S1 (suggestion): keep the message formatter private. Accepted: "What stays
    hidden" and plan Task 1 revised.
  - S2 (suggestion): latest status wins over an old message; show the confirm
    dialog; `worker` is optional. Accepted: guideline, visual and status example
    revised.
  - S3 (suggestion): the label is shared Web session text. Accepted: Frontend
    design section revised.
- Limits: baseline lint, types and 100 focused tests passed. No implementation
  ran.

### Pass 1 confirmation

- Reviewer: same agent, model and thinking level, fresh context.
- Result: B1, B2, S1 and S2 resolved. S3 not fully resolved: the Web page shows
  the status as the composer hint of an idle Web session, not in the page
  header. Accepted after confirmation: the Frontend design section now names the
  live session header and the composer hint (`web/state.js`). This is the
  reviewer's stated wording correction, with no behavior change.
- No new blocker.
- Final body SHA-256:
  `f2f9639a8e9c6147086af1ee874ee547d9451158a26c9f11dcc22506ea78c1cb`
- Outcome: `ready`
