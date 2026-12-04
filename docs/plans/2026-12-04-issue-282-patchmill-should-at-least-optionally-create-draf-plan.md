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

## Exact texts

Tests and code use these strings verbatim. Each task refers to them by name.

```text
T1 planning draft option:
Approve and open a draft planning PR

T2 unattended draft Gate fact (spec stage; "plan" at the plan stage):
required; publish the spec PR as a draft and stop until it is merged

T3 interactive handoff fact:
- Pull request handoff: after the checks pass, put the closing reference in the body but keep the pull request as a draft. Do not mark it ready. Patchmill asks the maintainer. A pull request that is already ready stays ready.

T4 unattended handoff fact:
- Pull request handoff: after the checks pass, put the closing reference in the body but keep the pull request as a draft. Do not mark it ready. A human marks it ready for review. A pull request that is already ready stays ready.

T5 implementation dialog title (N = issue, M = pull request):
Implementation of issue #N is done and its checks pass. How should pull request #M go to review?

T6 implementation dialog options:
Mark ready for review
Keep as draft

T7 draft PR feedback prefix:
The maintainer chose a draft PR. Open the planning pull request as a draft.

T8 interactive planningRules sentence (replaces "Open it only when feedback says the maintainer chose PR and the PR is missing, then submit again."):
Open it only when feedback says the maintainer chose PR or a draft PR and the PR is missing, then submit again.

T9 Review wait first line and extra bullet for a draft:
Draft pull request open for review: URL
- The pull request is a draft. When you want it ready for review, tell me to mark it ready.

T10 planning gate comment for an open draft (spec stage):
The spec pull request is a draft. Mark it ready and merge it before continuing.
```

## Global Constraints

- Config keys: `pullRequests.draft.planning` and
  `pullRequests.draft.implementation`, `boolean`, default `false`.
- The configured choice comes first in each dialog.
- New `planningApproval` value: `"pr-draft"`.
- Without the keys, behavior and texts stay unchanged. Existing tests pass,
  except tests that construct a full `Host`, `HumanChannel`, or
  `PatchmillConfig` literal.
- Never mark a draft ready in an unattended run.
- Skill text changes go to both `skills/<name>/SKILL.md` and
  `.patchmill/skills/<name>/SKILL.md`. The two copies stay identical.
- Verification: `npm run lint` and `npm test` pass.

## Review Focus

1. A draft that still says `Refs #N` must fail verification even when a draft
   handoff applies (Task 3 test).
2. An interactive run whose pull request is already ready must not show the
   implementation dialog (Task 6 test).
3. A dismissed dialog, a Console without UI, or a shutdown during the dialog
   keeps the draft, makes no host write, and lets shutdown settle (Task 6
   tests).
4. A `markPullRequestReady` failure must not stop the run: notify, then the
   Review wait with the draft (Task 6 test).
5. An unattended Conflict resolution of a kept draft keeps the draft and the
   issue stays done (Task 4 and Task 6 tests).

---

### Task 1: Configuration keys

**Files:**

- Modify: `src/config/config.ts` (type `PatchmillConfig`, `DEFAULT_CONFIG`,
  `schema`)
- Modify: `README.md` and
  `site/src/content/docs/getting-started/configuration.md`
- Test: `src/config/config.test.ts`

**Interfaces:**

- Produces: `config.pullRequests.draft.planning: boolean`,
  `config.pullRequests.draft.implementation: boolean`.

- [ ] **Step 1: Write failing tests** in `config.test.ts`:
      `pull request draft keys default to false`,
      `pull request draft keys load booleans` (`implementation: true`), and
      `pull request draft keys reject a string` (`"yes"` throws `ConfigError`
      naming `pullRequests.draft.planning`).
- [ ] **Step 2: Run** `node --test src/config/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the type, defaults, and two `boolean` schema paths.
      Add the keys to the README example and key list, and to the site
      configuration page: they open planning and implementation pull requests as
      drafts in unattended runs and put the draft option first in interactive
      runs.
- [ ] **Step 4: Run** the test file and `npm run check:types`. Fix full
      `PatchmillConfig` literals in tests if the type check reports them.
      Expected: PASS.
- [ ] **Step 5: Commit** `feat(config): add pullRequests.draft keys`.

### Task 2: Host operation `markPullRequestReady`

**Files:**

- Modify: `src/host/types.ts` (`Host`), `src/host/github-gh.ts`,
  `src/host/forgejo-tea.ts`, `test-support/fake-host.ts`
- Test: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`

**Interfaces:**

- Produces: `Host.markPullRequestReady(n: number): Promise<void>`.

- [ ] **Step 1: Write failing tests** with the existing fake runners. GitHub:
      `markPullRequestReady runs gh pr ready` (args `["pr", "ready", "7"]`).
      Forgejo: `markPullRequestReady removes the WIP prefix from the title` (GET
      of pull 7 returns title `WIP: Add polls`; expect a PATCH with
      `{"title":"Add polls"}`);
      `markPullRequestReady makes no change for a ready pull request` (no
      prefix, `draft` false: no PATCH);
      `markPullRequestReady throws for a draft without a known prefix`
      (`draft: true`, title `Add polls`).
- [ ] **Step 2: Run** both test files. Expected: FAIL.
- [ ] **Step 3: Implement.** GitHub: `this.ghOk(["pr", "ready", String(n)])`.
      Forgejo: read the pull through `this.scoped(["api", path])`, strip the
      prefix and the spaces after it (`/^\[?(?:draft|wip)\]?\s*[:\-\s]\s*/i`),
      PATCH through `scoped(["api", path, "--method", "PATCH", "-d", json])` as
      `commentIssue` does. Throw when `draft` is true and nothing matched. Fake
      host: record the call and set `draft = false`.
- [ ] **Step 4: Run** both test files and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(host): mark a draft pull request ready`.

### Task 3: Verification, Review wait, and gate comment accept drafts

**Files:**

- Modify: `src/kernel/verify.ts` (`VerifyInput`, `pullRequestGaps`)
- Modify: `src/kernel/review-wait.ts` (`isReviewWait`, `reviewWaitMessage`,
  `reviewWait`)
- Modify: `src/kernel/comments.ts` (`planningGateComment`)
- Test: `src/kernel/verify.test.ts`, `src/kernel/review-wait.test.ts`, and a new
  `src/kernel/comments.test.ts`

**Interfaces:**

- Produces: `VerifyInput.draftHandoff?: boolean`;
  `reviewWaitMessage(input: { url: string; issue: number; recheck: boolean; draft?: boolean }): string`.

- [ ] **Step 1: Write failing tests.** `verify.test.ts`:
      `a draft that closes the issue verifies with a draft handoff` (draft,
      `Closes #9`, `draftHandoff: true` → `done`);
      `a draft that only refers to the issue fails with a draft handoff`
      (`Refs #9` → `needsInfo`, message matches `/does not close #9/`). The
      existing draft case without `draftHandoff` keeps failing.
      `review-wait.test.ts`:
      `isReviewWait accepts an open draft that closes the issue`;
      `isReviewWait rejects an open draft without a closing reference`;
      `the draft message names the draft and how to mark it ready` (T9). Gate
      comment: an open draft spec pull request gives T10.
- [ ] **Step 2: Run** the files. Expected: FAIL.
- [ ] **Step 3: Implement.** Skip the draft gap when `input.draftHandoff`. Drop
      `!pr.draft` from `isReviewWait`. `reviewWait` passes
      `draft: facts.pullRequest!.draft`. The texts for a ready pull request stay
      byte-identical.
- [ ] **Step 4: Run** the files. Expected: PASS.
- [ ] **Step 5: Commit** `feat(kernel): accept a draft handoff`.

### Task 4: Envelope facts and skill text

**Files:**

- Modify: `src/kernel/envelope.ts` (`RunEnvelopeInput`, `renderRunEnvelope`,
  `planningRules`)
- Modify: `src/kernel/run-envelope.md` (new `{{handoff}}` placeholder after
  `{{gate}}`)
- Modify: `src/kernel/interactive-loop.ts` (`preparePhasePrompt` passes the
  config)
- Modify: `skills/patchmill-planning/SKILL.md`,
  `skills/patchmill-implementation/SKILL.md`, and their `.patchmill/skills/`
  copies
- Test: `src/kernel/envelope.test.ts`

**Interfaces:**

- Consumes: `config.pullRequests.draft` (Task 1).
- Produces:
  `RunEnvelopeInput.draftPullRequests?: { planning: boolean; implementation: boolean }`.

- [ ] **Step 1: Write failing tests** in `envelope.test.ts`:
      `unattended planning with draft planning asks for a draft PR` (Gate fact
      is T2); `interactive implementation states the draft handoff` (contains
      T3);
      `unattended implementation with draft implementation states the human ready step`
      (contains T4);
      `a conflict resolution of a draft states the human ready step`
      (`conflictResolution: true`, `pullRequest.draft` true, config `false`:
      contains T4);
      `unattended implementation without the key has no handoff fact`;
      `interactive planning names the draft PR choice` (contains T8).
- [ ] **Step 2: Run** `node --test src/kernel/envelope.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the Gate text, `planningRules` (T8), and the
      `handoff` value: T3 when interactive implementation; T4 when unattended
      implementation and either `draftPullRequests.implementation` or
      (`conflictResolution` and `facts.pullRequest?.draft`); otherwise empty.
      Pass `draftPullRequests: config.pullRequests.draft` from
      `preparePhasePrompt`.
- [ ] **Step 4: Update the skills.** Planning, "Planning pull requests": keep
      the ready default. When the Gate fact or maintainer feedback asks for a
      draft, use `gh pr create --draft …`, or a `WIP: <title>` on Forgejo. Reuse
      an existing pull request in its current state. Implementation, "Ready":
      with a `Pull request handoff` fact, update the body with the closing
      reference but do not mark the pull request ready. A ready pull request
      stays ready. Implementation, "Merge conflicts": change "Keep the pull
      request ready" to "Keep the pull request's current state". Check that
      `diff -r skills/patchmill-planning .patchmill/skills/patchmill-planning`
      and the same for implementation print nothing.
- [ ] **Step 5: Run** the envelope tests and `npm run lint:md`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(kernel): tell agents about draft pull requests`.

### Task 5: Planning approval with a draft PR option

**Files:**

- Modify: `src/kernel/launch.ts` (`PhaseLaunch.planningGate`,
  `PhaseRun.planningApproval`)
- Modify: `src/kernel/interactive-loop.ts` (set `planningGate.draftFirst`)
- Modify: `src/console/planning-dialog.ts`, `src/console/tools.ts`
- Modify: `src/kernel/chat-approval.ts`; the `planningApproval` unions in
  `src/kernel/run-once.ts`, `src/console/controller.ts`,
  `src/console/planning-conversation.ts`
- Test: `src/console/planning-dialog.test.ts`,
  `src/console/planning-approval.test.ts`, `src/kernel/chat-approval.test.ts`

**Interfaces:**

- Produces:
  `planningGate?: { required: boolean; pullRequest: boolean; draftFirst?: boolean }`;
  `planningApproval?: "pr" | "pr-draft" | "no-pr"`.

- [ ] **Step 1: Write failing tests.** Dialog:
      `a PR gate offers a draft planning PR` (options: "Approve and open a
      planning PR", T1, "Approve without a PR (continue now)", "Request
      changes"); `draftFirst puts the draft option first`. Tool: the draft
      option submits `"pr-draft"`. Chat approval:
      `approval plus draft PR asks for a missing draft PR` (feedback starts with
      T7).
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** `draftFirst` comes from
      `config.pullRequests.draft.planning`. The tool maps T1 to `"pr-draft"`
      only when `gate.required`. `verifyPlanningApproval` treats `"pr-draft"`
      like `"pr"` and uses T7 as the prefix.
- [ ] **Step 4: Run** the three files and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(console): offer a draft planning PR`.

### Task 6: Draft handoff in `run-once` and the Console

**Files:**

- Create: `src/kernel/draft-handoff.ts`
- Modify: `src/kernel/human-channel.ts`, `src/kernel/run-once.ts`
- Modify: `src/console/controller.ts`, `src/console/extension.ts`,
  `src/console/tools.ts` (review-wait prompt guidelines)
- Modify: `test-support/fake-human.ts`, `test-support/fake-extension-api.ts`
- Test: `src/kernel/draft-handoff.test.ts`, `src/console/controller.test.ts`,
  `src/console/extension.test.ts`, `src/kernel/interactive-waits.test.ts`,
  `src/kernel/run-once-failures.test.ts`,
  `src/kernel/run-once-conflicts.test.ts`

**Interfaces:**

- Consumes: `Host.markPullRequestReady` (Task 2), `VerifyInput.draftHandoff`
  (Task 3), handoff facts (Task 4).
- Produces:
  `HumanChannel.choosePullRequestReadiness(input: { issue: number; pullRequest: { number: number; url: string }; draftFirst: boolean }): Promise<"ready" | "draft">`;
  `handOffDraft(input: { facts: Facts; issue: number; draftFirst: boolean; host: Pick<Host, "markPullRequestReady">; human: HumanChannel; refresh: () => Promise<Facts> }): Promise<Facts>`.

- [ ] **Step 1: Write failing tests.**
  - `draft-handoff.test.ts` with stub host and human:
    `a ready PR is not asked about`;
    `ready marks the PR ready and refreshes facts`; `draft makes no host write`;
    `a host failure notifies and keeps the draft` (notify text contains the
    error message; returns the unrefreshed facts).
  - `controller.test.ts`: `the readiness dialog uses the configured order`
    (select gets T5 and T6, "Keep as draft" first when `draftFirst`);
    `no answer keeps the draft`; `a controller without select keeps the draft`;
    `shutdown during a pending readiness dialog keeps the draft and settles`.
  - `extension.test.ts`: `session_start passes ui.select to the controller` (add
    `select` to the fake extension API).
  - `interactive-waits.test.ts`: a worker that ends with a draft `Closes #9`
    pull request and a human that answers `ready` reaches the Review wait with
    `draft: false` on the fake host.
  - `run-once-failures.test.ts`: with `pullRequests.draft.implementation: true`,
    an unattended draft `Closes #9` ends `completed` with `agent-done`.
  - `run-once-conflicts.test.ts`: an unattended Conflict resolution of a `done`
    draft `Closes #9` pull request with config `false` verifies `done`, and its
    prompt contains T4.
- [ ] **Step 2: Run** the files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `run-once.ts` passes `draftHandoff` to `verifyPlanningApproval` when
    `phase === "implementation"` and one of: `!!deps.human`,
    `config.pullRequests.draft.implementation`, or
    `resolving && facts.pullRequest?.draft`. It calls `handOffDraft` before
    `review(after.facts, false)` and passes the returned facts on.
  - The controller takes an optional `select(title, options, signal)`
    dependency, which the extension captures from `ctx.ui.select` at
    `session_start` when `ctx.hasUI`. The controller aborts the pending signal
    in `close()`. A closing controller, a missing `select`, or an `undefined`
    answer returns `"draft"`.
  - `fakeHuman` gets `onReadiness?` (default `"draft"`) and records `readiness`.
  - The review-wait guideline in `tools.ts` keeps the pull request's current
    state, and marks a draft ready only on request with `gh pr ready <number>`
    or `tea pulls edit <number> --title <title>`.
- [ ] **Step 4: Run** the files, then `npm run lint` and `npm test`. Expected:
      PASS.
- [ ] **Step 5: Commit** `feat(kernel): ask before a draft goes to review`.

## Verification

- Automated tests above cover behavior: config parsing, host commands,
  verification, Review wait, gate comment, envelope facts, dialogs, handoff,
  shutdown, and the conflict path.
- Skill, README, and site text: no tests (Testing Value Gate). Check by direct
  inspection, `npm run lint:md`, and the `diff -r` of the skill copies.
- No npm dependency changes, so no Nix build.

## Visual explanation

Task order and ownership:

```mermaid
flowchart LR
    T1[1 Config keys] --> T4[4 Envelope + skills]
    T1 --> T5[5 Planning dialog]
    T2[2 Host markPullRequestReady] --> T6[6 Draft handoff]
    T3[3 Verify + Review wait] --> T6
    T4 --> T6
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
src/console/controller.ts     Task 6  readiness dialog, abort on shutdown
```

## Planning review

### Entry 1: combined pass (spec and plan)

- **Scope:** this plan, together with
  `docs/specs/2026-12-04-issue-282-patchmill-should-at-least-optionally-create-draf-design.md`.
- **Reviewer:** canonical `reviewer` agent, model
  `claude-bridge/claude-opus-5-5`, thinking `high`, base revision `2fedc52`.
- **Reviewed body SHA-256:** plan
  `9e53b2f51d5e1886a3289d34063f85e8c3c6d6e8428ff945f303c281f2e02dc4`, spec
  `ae5321195e8897728fd1413909c210d299f2aa928e89ac617cbb21e701477001`.
- **Survey:** as in the spec record. The reviewer found the new seams real (two
  production host adapters plus the fake; Console controller plus `fakeHuman`)
  and `draft-handoff.ts` deep enough to pass the deletion test.
- **Findings and dispositions:**
  - B1 and B2 (blockers): accepted, with Task 4 and Task 6 tests for the
    conflict path and the shutdown path.
  - S1, literal texts broken by reflow. Accepted: the "Exact texts" block
    (T1–T10).
  - S2, no `run-once` test for the unattended opt-in. Accepted (Task 6).
  - S3, extension `select` wiring untested. Accepted (Task 6).
  - S9, interactive test placement. Accepted: `interactive-waits.test.ts`.
  - S4–S8: see the spec record; plan tasks follow them.
- **Inspection limits:** as in the spec record.
- **Confirmation:** a fresh scoped pass on `bc61571` found no blockers. It
  suggested S-C2 (exact Forgejo strip pattern, cite `commentIssue`), S-C3
  (spaces inside test names), and S-C4 (name `comments.test.ts`). All accepted
  as editorial fixes.
- **Compared spec body SHA-256:**
  `e685787a6e6fecb6a454e60c5c5e1f5279621e222ee9f998201e6defcb171107`
- **Final body SHA-256:**
  `de5a3b47a043ef5bc87961498e55eaa6d5deffd73cdc000aec9c600bf41197f4`
- **Outcome:** `ready`
