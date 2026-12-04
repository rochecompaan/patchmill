# Draft Pull Requests Implementation Plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill (kernel run). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Open planning and implementation pull requests as drafts on request:
config-driven in unattended runs, a maintainer choice in interactive runs.

**Architecture:** Two config keys feed the run envelope (agent instructions),
the planning approval dialog, and verification. A new kernel module
`draft-handoff.ts` asks the maintainer through a new `HumanChannel` method after
a verified interactive implementation, and marks the pull request ready through
a new `Host.markPullRequestReady`.

**Tech Stack:** TypeScript on Node (`node --test`), Pi extension API, `gh` and
`tea` CLIs.

**Spec:**
[`docs/specs/2026-12-04-issue-282-patchmill-should-at-least-optionally-create-draf-design.md`](../specs/2026-12-04-issue-282-patchmill-should-at-least-optionally-create-draf-design.md)

## Inputs

- The spec above, including its `## Visual explanation`.
- `GLOSSARY.md` (**Draft handoff**, **Review wait**).
- No mockups: frontend design does not apply.

## Global Constraints

- Config keys: `pullRequests.draft.planning` and
  `pullRequests.draft.implementation`, `boolean`, default `false`.
- Planning dialog option text: `Approve and open a draft planning PR`.
- Implementation dialog title:
  `Implementation of issue #<N> is done and its checks pass. How should pull request #<M> go to review?`
- Implementation dialog options: `Mark ready for review`, `Keep as draft`.
- The configured choice comes first in each dialog.
- New `planningApproval` value: `"pr-draft"`.
- Without the keys, behavior and texts stay unchanged (existing tests pass
  unedited, except tests that construct a full `Host`, `HumanChannel`, or
  `PatchmillConfig`).
- Never mark a draft ready in an unattended run.
- Skill text changes go to both `skills/<name>/SKILL.md` and
  `.patchmill/skills/<name>/SKILL.md`; the two copies stay identical.
- Verification: `npm run lint` and `npm test` pass.

## Review Focus

1. A draft that still says `Refs #N` must fail verification even when a draft
   handoff applies (Task 3 test).
2. An interactive run whose pull request is already ready must not show the
   implementation dialog (Task 6 test).
3. A dismissed dialog or a Console without UI keeps the draft and makes no host
   write (Task 6 test).
4. A `markPullRequestReady` failure must not stop the run: notify, then the
   Review wait with the draft (Task 6 test).
5. An interactive restart with a kept draft that closes the issue resumes the
   Review wait, not a new implementation session (Task 3 test on
   `isReviewWait`).

---

### Task 1: Configuration keys

**Files:**

- Modify: `src/config/config.ts` (type `PatchmillConfig`, `DEFAULT_CONFIG`,
  `schema`)
- Modify: `README.md` (configuration example and key list)
- Test: `src/config/config.test.ts`

**Interfaces:**

- Produces: `config.pullRequests.draft.planning: boolean`,
  `config.pullRequests.draft.implementation: boolean`.

- [ ] **Step 1: Write failing tests** in `config.test.ts`:
      `pull request draft keys default to false` (load an empty config, assert
      both `false`); `pull request draft keys load booleans` (set
      `implementation: true`, assert it);
      `pull request draft keys reject a     string` (`"yes"` throws
      `ConfigError` that names `pullRequests.draft.planning`).
- [ ] **Step 2: Run** `node --test src/config/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add
      `pullRequests: { draft: { planning: boolean;     implementation: boolean } }`
      to the type and defaults, and two `boolean` schema paths. Update the
      README example and add one key-list bullet: the keys open planning and
      implementation pull requests as drafts in unattended runs, and set the
      first option in interactive runs.
- [ ] **Step 4: Run** the test file, then `npm run check:types`. Fix other full
      `PatchmillConfig` literals in tests if the type check reports them.
      Expected: PASS.
- [ ] **Step 5: Commit** `feat(config): add pullRequests.draft keys`.

### Task 2: Host operation `markPullRequestReady`

**Files:**

- Modify: `src/host/types.ts` (`Host`)
- Modify: `src/host/github-gh.ts`, `src/host/forgejo-tea.ts`,
  `test-support/fake-host.ts`
- Test: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`

**Interfaces:**

- Produces: `Host.markPullRequestReady(n: number): Promise<void>`.

- [ ] **Step 1: Write failing tests** with the existing fake runners: GitHub
      `markPullRequestReady runs gh pr ready` (asserts args
      `["pr", "ready", "7"]`). Forgejo
      `markPullRequestReady removes the WIP prefix from the title` (GET
      `/repos/{owner}/{repo}/pulls/7` returns title `WIP: Add polls`; asserts a
      PATCH to the same path with `{"title":"Add polls"}`). Forgejo
      `markPullRequestReady leaves a title without a prefix unchanged` (no PATCH
      call).
- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement.** GitHub: `this.ghOk(["pr", "ready", String(n)])`.
      Forgejo: read the pull through `this.scoped(["api", path])`, strip the
      prefix with the same pattern as `mapPull`
      (`/^\[?(?:draft|wip)\]?\s*[:\-\s]\s*/i`), and PATCH only when the title
      changed. Fake host: record the call and set `draft = false`.
- [ ] **Step 4: Run** both test files and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(host): mark a draft pull request ready`.

### Task 3: Verification and Review wait accept a Draft handoff

**Files:**

- Modify: `src/kernel/verify.ts` (`VerifyInput`, `pullRequestGaps`)
- Modify: `src/kernel/review-wait.ts` (`isReviewWait`, `reviewWaitMessage`,
  `reviewWait`)
- Test: `src/kernel/verify.test.ts`, `src/kernel/review-wait.test.ts`

**Interfaces:**

- Produces: `VerifyInput.draftHandoff?: boolean`;
  `reviewWaitMessage(input: { url: string; issue: number; recheck: boolean; draft?: boolean }): string`.

- [ ] **Step 1: Write failing tests.** `verify.test.ts`:
      `a draft that closes the issue verifies with a draft handoff` (draft
      `true`, body `Closes #9`, `draftHandoff: true` → label `done`);
      `a draft that only refers to the issue fails with a draft handoff` (body
      `Refs #9` → `needsInfo`, message matches `/does not close #9/`). The
      existing `draft PR` case without `draftHandoff` keeps failing.
      `review-wait.test.ts`:
      `isReviewWait accepts an open draft that closes     the issue`;
      `isReviewWait rejects an open draft without a closing     reference`;
      `the draft message names the draft and how to mark it ready` (first line
      `Draft pull request open for review: https://x/pr/1`, extra bullet
      `- The pull request is a draft. When you want it ready for review,     tell me to mark it ready.`).
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** Skip the draft gap when `input.draftHandoff`. Drop
      `!pr.draft` from `isReviewWait`. `reviewWait` passes
      `draft: facts.pullRequest!.draft` to the message. The ready-PR text stays
      byte-identical.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(kernel): accept a draft handoff`.

### Task 4: Envelope facts and skill text

**Files:**

- Modify: `src/kernel/envelope.ts` (`RunEnvelopeInput`, `renderRunEnvelope`)
- Modify: `src/kernel/run-envelope.md` (new `{{handoff}}` placeholder after
  `{{gate}}`)
- Modify: `src/kernel/interactive-loop.ts` (`preparePhasePrompt` passes the
  config)
- Modify: `skills/patchmill-planning/SKILL.md`,
  `skills/patchmill-implementation/SKILL.md` and their `.patchmill/skills/`
  copies
- Test: `src/kernel/envelope.test.ts`

**Interfaces:**

- Consumes: `config.pullRequests.draft` (Task 1).
- Produces:
  `RunEnvelopeInput.draftPullRequests?: { planning: boolean; implementation: boolean }`.

- [ ] **Step 1: Write failing tests** in `envelope.test.ts`:
      `unattended planning with draft planning asks for a draft PR` (stage
      `spec`, gate fact equals
      `required; publish the spec PR as a draft and     stop until it is merged`);
      `interactive implementation states the draft     handoff` (contains
      `- Pull request handoff: after the checks pass, put     the closing reference in the body but keep the pull request as a draft.     Do not mark it ready. Patchmill asks the maintainer. A pull request that     is already ready stays ready.`);
      `unattended implementation with draft     implementation states the human ready step`
      (ends with `A human marks it     ready for review.`);
      `unattended implementation without the key has no     handoff fact`.
- [ ] **Step 2: Run** `node --test src/kernel/envelope.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the Gate text and the `handoff` value (empty string
      when no draft handoff applies). Pass
      `draftPullRequests: config.pullRequests.draft` from `preparePhasePrompt`.
- [ ] **Step 4: Update the skills.** Planning, "Planning pull requests": keep
      the ready default, but when the Gate fact or maintainer feedback asks for
      a draft, use `gh pr create --draft …` or a `WIP: <title>` on Forgejo;
      reuse an existing pull request in its current state. Implementation,
      "Ready": when the envelope has a `Pull request handoff` fact, update the
      body with the closing reference but do not mark the pull request ready; a
      ready pull request stays ready. Keep both copies identical
      (`diff -r skills/patchmill-planning .patchmill/skills/patchmill-planning`
      prints nothing; same for implementation).
- [ ] **Step 5: Run** the envelope tests and `npm run lint:md`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(kernel): tell agents about draft pull requests`.

### Task 5: Planning approval with a draft PR option

**Files:**

- Modify: `src/kernel/launch.ts` (`PhaseLaunch.planningGate`,
  `PhaseRun.planningApproval`)
- Modify: `src/kernel/interactive-loop.ts` (set `planningGate.draftFirst`)
- Modify: `src/console/planning-dialog.ts`, `src/console/tools.ts`
- Modify: `src/kernel/chat-approval.ts`, `src/kernel/run-once.ts` (session
  record type)
- Test: `src/console/planning-dialog.test.ts`,
  `src/console/planning-approval.test.ts`, `src/kernel/chat-approval.test.ts`

**Interfaces:**

- Produces:
  `planningGate?: { required: boolean; pullRequest: boolean; draftFirst?: boolean }`;
  `planningApproval?: "pr" | "pr-draft" | "no-pr"`.

- [ ] **Step 1: Write failing tests.** Dialog:
      `a PR gate offers a draft     planning PR` (options equal
      `["Approve and open a planning PR", "Approve     and open a draft planning PR", "Approve without a PR (continue now)",     "Request changes"]`);
      `draftFirst puts the draft option first`. Tool: selecting the draft option
      submits `planningApproval: "pr-draft"`. Chat approval:
      `approval plus draft PR asks for a missing draft PR` (feedback starts with
      `The maintainer chose a draft PR. Open the planning     pull request as a draft.`).
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** `draftFirst` comes from
      `config.pullRequests.draft.planning`. The tool maps the new option to
      `"pr-draft"` only when `gate.required`. `verifyPlanningApproval` treats
      `"pr-draft"` like `"pr"` and uses the draft feedback prefix.
- [ ] **Step 4: Run** the three files and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): offer a draft planning PR`.

### Task 6: Interactive Draft handoff

**Files:**

- Create: `src/kernel/draft-handoff.ts`
- Modify: `src/kernel/human-channel.ts`, `src/kernel/run-once.ts`
- Modify: `src/console/controller.ts`, `src/console/extension.ts`,
  `src/console/tools.ts` (review-wait prompt guidelines)
- Modify: `test-support/fake-human.ts`
- Test: `src/kernel/draft-handoff.test.ts`, `src/console/controller.test.ts`,
  one interactive case in `src/kernel/run-once.test.ts`

**Interfaces:**

- Consumes: `Host.markPullRequestReady` (Task 2), `VerifyInput.draftHandoff`
  (Task 3).
- Produces:
  `HumanChannel.choosePullRequestReadiness(input: { issue: number; pullRequest: { number: number; url: string }; draftFirst: boolean }): Promise<"ready" | "draft">`;
  `handOffDraft(input: { facts: Facts; issue: number; draftFirst: boolean; host: Pick<Host, "markPullRequestReady">; human: HumanChannel; refresh: () => Promise<Facts> }): Promise<Facts>`.

- [ ] **Step 1: Write failing tests** in `draft-handoff.test.ts` with stub host
      and human: `a ready PR is not asked about` (no human call, same facts);
      `ready marks the PR ready and refreshes facts`;
      `draft makes no     host write`;
      `a host failure notifies and keeps the draft` (notify text contains the
      error message; returns the unrefreshed facts). `controller.test.ts`:
      `the readiness dialog uses the configured order` (select receives the
      agreed title and options, `Keep as draft` first when `draftFirst`);
      `no answer keeps the draft`;
      `a controller without     select keeps the draft`. `run-once.test.ts`: an
      interactive scenario whose worker ends with a draft `Closes #9` PR and
      whose human answers `ready` reaches the Review wait with `draft: false` on
      the fake host.
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** `handOffDraft` returns the facts for the Review
      wait. In `run-once.ts`, pass
      `draftHandoff: phase === "implementation" &&     (!!deps.human || config.pullRequests.draft.implementation)`
      to `verifyPlanningApproval`, and call `handOffDraft` before
      `review(after.facts, false)`. The controller takes an optional
      `select(title, options)` dependency, which the extension captures from
      `ctx.ui.select` at `session_start` when `ctx.hasUI`. A closing controller
      returns `"draft"`. `fakeHuman` gets `onReadiness?` (default `"draft"`) and
      records `readiness`. Change the review-wait guideline in `tools.ts` to
      keep the pull request's current state and to mark a draft ready only on
      request.
- [ ] **Step 4: Run** the three files, then `npm run lint` and `npm test`.
      Expected: PASS.
- [ ] **Step 5: Commit** `feat(kernel): ask before a draft goes to review`.

## Verification

- Automated tests above cover behavior: config parsing, host commands,
  verification, Review wait, envelope facts, dialogs, and the handoff.
- Skill and README text: no tests (Testing Value Gate). Check by direct
  inspection, `npm run lint:md`, and the `diff -r` of the skill copies.
- No npm dependency changes, so no Nix build.

## Visual explanation

Task order and ownership:

```mermaid
flowchart LR
    T1[1 Config keys] --> T4[4 Envelope + skills]
    T1 --> T5[5 Planning dialog]
    T2[2 Host markPullRequestReady] --> T6[6 Interactive handoff]
    T3[3 Verify + Review wait] --> T6
    T1 --> T6
```

```text
src/config/config.ts          Task 1  keys and defaults
src/host/*                    Task 2  markPullRequestReady
src/kernel/verify.ts          Task 3  which PR completes implementation
src/kernel/review-wait.ts     Task 3  draft-aware wait
src/kernel/envelope.ts        Task 4  agent instructions
src/console/planning-dialog   Task 5  draft planning PR option
src/kernel/draft-handoff.ts   Task 6  ask, mark ready, report failure
```
