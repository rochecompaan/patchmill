# Guidance wait visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Show a Guidance wait to the Console agent in the run status, the
blocked-worker message, and the tool guidelines, so that it sends the answer
instead of telling the maintainer to restart.

**Architecture:** `ConsoleController` keeps a console-local `GuidanceWait` in
its `waiting` field while `awaitGuidance` is open. The tool texts in
`src/console/tools.ts` and the status label in `src/console/run-status.ts`
change. The kernel stays the same.

**Tech Stack:** TypeScript, Node test runner, Pi extension API.

**Spec:**
[`docs/specs/2026-12-14-issue-521-console-agent-tells-the-maintainer-to-restart-wh-design.md`](../specs/2026-12-14-issue-521-console-agent-tells-the-maintainer-to-restart-wh-design.md)

**Inputs:** the spec above, its Visual explanation, and the `GLOSSARY.md`
entries **Guidance wait** and **Console agent**. The spec has no mockup and no
spec explainer.

## Global Constraints

- Do not change `Wait` in `src/kernel/human-channel.ts`.
- Do not change `src/console/run-end.ts`.
- Keep the confirm dialog in `patchmill_confirm_block_guidance`.
- Copy the message, tool, and label texts verbatim from the spec's Design
  section.

## Review Focus

- `patchmill_continue_issue_run` during a Guidance wait must not clear the wait.
  A later confirm must still resolve the answer (Task 1 test).
- A shutdown during a Guidance wait must clear `waiting` and resolve `quit`
  (Task 1 test).
- `awaitGuidance` without a snapshot must still post a message without
  `#undefined` (Task 1 test).
- A second `awaitGuidance` after a confirm must set a new wait with the new
  question (Task 1 test).
- The existing status test with a gate wait must keep its exact shape (the
  existing test in `controller.test.ts` stays green).

---

### Task 1: Guidance wait in the controller

**Files:**

- Modify: `src/console/controller.ts`
- Test: `src/console/controller.test.ts`

**Interfaces:**

- Produces:
  `export type GuidanceWait = { kind: "guidance"; question: string; message: string }`
  and `export type ConsoleWait = Wait | GuidanceWait` from
  `src/console/controller.ts`. `ConsoleStatus.waiting?: ConsoleWait`.
- The message formatter stays private to `controller.ts`. It produces the exact
  text from the spec's "The blocked-worker message" section. Tests read the
  message from `pi.messages` and from `status()`.

- [ ] **Step 1: Write the failing tests** in `src/console/controller.test.ts`.
      Update `confirmed guidance resolves the pending block once`: the posted
      content now contains `Which auth provider?` and
      `patchmill_confirm_block_guidance`, with `display: true` and
      `triggerTurn: true`. Add:
  - `a guidance wait shows in the status until it is answered`:
    `awaitGuidance("Which provider?")`, then `status().waiting.kind` is
    `"guidance"`, `waiting.question` is `"Which provider?"`, and
    `waiting.message` equals the content of the last `pi.messages` entry.
    `confirmGuidance("Use OAuth")` returns
    `"Guidance submitted. The worker resumes in this Issue run."`, the pending
    promise resolves `{ kind: "guidance", text: "Use OAuth" }`, and
    `status().waiting` is `undefined`. A second `awaitGuidance("Next?")` sets
    `waiting.question` to `"Next?"`. After `shutdown()`, that promise resolves
    `{ kind: "quit" }` and `waiting` is `undefined`.
  - `the guidance message names the issue, the question and the tool`: in a
    started run with a snapshot for issue 9 (follow the existing `startIssueRun`
    tests), the posted content contains `issue #9`,
    `Question from the worker:\nWhich provider?`, and
    `patchmill_confirm_block_guidance`. `awaitGuidance("Q")` without a started
    run posts content that starts with
    `The implementation worker is blocked and needs an answer.` and does not
    contain `#undefined`.
  - `continue during a guidance wait points to the guidance tool`:
    `awaitGuidance("Q")`, then `continueRun()` returns the spec's continue text,
    `status().waiting.kind` is still `"guidance"`, and a later
    `confirmGuidance("A")` resolves the pending promise.
  - Update the guidance tool test: the confirmed call returns the new
    confirmation text.

- [ ] **Step 2: Run the tests and see them fail**

  Run: `node --test src/console/controller.test.ts`

  Expected: FAIL in the new and updated tests.

- [ ] **Step 3: Implement** in `src/console/controller.ts`: the two types, a
      private message formatter, the `waiting: ConsoleWait | undefined` field,
      `awaitGuidance` (set `waiting`, post and report the message for `summary`
      and `this.snapshot?.issue`), `confirmGuidance` (clear `waiting`, then
      resolve, return the new text), and `continueRun` (return the guidance
      pointer when `this.guidance` is set and no continuation exists).

- [ ] **Step 4: Run the tests and see them pass**

  Run:
  `node --test src/console/controller.test.ts src/console/extension.test.ts`

  Expected: PASS.

- [ ] **Step 5: Commit**

  `git commit -m "fix(console): show the Guidance wait in the run status and message"`

### Task 2: Tool guidelines and status label

**Files:**

- Modify: `src/console/tools.ts`, `src/console/run-status.ts`
- Test: `src/console/run-status.test.ts`

**Interfaces:**

- Consumes: nothing from Task 1.

- [ ] **Step 1: Write the failing test.** In `labels every run state`, the
      `blocked` case expects `"blocked — answer the worker's question"`. In
      `counts wide characters without splitting graphemes`, call
      `formatRunStatus` with a `StatusLine` that has a fixed `label: "blocked"`
      instead of `snap("blocked", ...)`. Keep its widths and expected strings,
      so the truncation cases do not depend on the state label.

- [ ] **Step 2: Run it and see it fail**

  Run: `node --test src/console/run-status.test.ts`

  Expected: FAIL on the `blocked` case only.

- [ ] **Step 3: Implement.** Change `labels.blocked` in
      `src/console/run-status.ts`. In `src/console/tools.ts`, set the new
      description and the three `promptGuidelines` of
      `patchmill_confirm_block_guidance`, and replace the last guideline of
      `patchmill_continue_issue_run`. Use the spec texts verbatim.

- [ ] **Step 4: Run the tests and see them pass**

  Run:
  `node --test src/console/run-status.test.ts src/console/controller.test.ts`

  Expected: PASS.

- [ ] **Step 5: Commit**

  `git commit -m "fix(console): guide the Console agent to answer a Guidance wait"`

### Task 3: Verify

- [ ] **Step 1:** Run `npm run lint`. Expected: exit 0.
- [ ] **Step 2:** Run `npm test`. Expected: exit 0.
- [ ] **Step 3:** Read the diff of `src/console/tools.ts` and
      `src/console/controller.ts`. Make sure that:
  - the message that `awaitGuidance` posts says that the run is still open and
    waits for the maintainer's answer, and names
    `patchmill_confirm_block_guidance`;
  - each guideline and tool text matches the spec; and
  - no text tells the agent to quit or restart while a run waits.

No npm dependency changes, so the Nix build does not apply.

## Visual explanation

Task order and ownership:

```text
Task 1  controller.ts      GuidanceWait, message, status, continue pointer
   │
Task 2  tools.ts           guidelines (independent of Task 1 code)
        run-status.ts      blocked label
   │
Task 3  lint + full test suite + message and guideline read-through
```

## Planning review

### Pass 1: combined spec and plan review

- Scope: this plan, combined with the spec
  `docs/specs/2026-12-14-issue-521-console-agent-tells-the-maintainer-to-restart-wh-design.md`.
- Reviewer: `reviewer` agent, model `openai-codex/gpt-6.2-sol` (configured
  override), thinking `xhigh`. Base revision
  `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`.
- Reviewed body SHA-256: not recorded for the first draft. The confirmation
  reviewed the corrected body.
- Findings: B1 (Task 2 grapheme tests), B2 (Task 3 message read-through), S1
  (private formatter), S2 and S3 (spec only). All accepted. The spec's record
  lists the revisions.
- Limits: no implementation ran.

### Pass 1 confirmation

- Result: all plan corrections resolved. No new blocker.
- Spec body SHA-256 compared:
  `f2f9639a8e9c6147086af1ee874ee547d9451158a26c9f11dcc22506ea78c1cb`
- Final body SHA-256:
  `fa8f6a581005ff01b730759e9ced47b4a9a3cd8969f36124c7533ab4aa29dbe0`
- Outcome: `ready`
