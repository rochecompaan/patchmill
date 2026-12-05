# Start the interactive implementation worker with fresh context: implementation plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Console starts the implementation worker with fresh context, not
as a fork of the Console session.

**Architecture:** `SubagentsClient.spawnWorker` sends `context: "fresh"` in its
`spawn` request. The task stays the envelope. Resume, cost accounting, and the
launcher do not change. A fork-only test, a fork-only comment, and a fork-era
sentence in the managed worker agent go away.

**Tech Stack:** TypeScript, Node.js test runner, pi-subagents RPC.

**Spec:**
[`docs/specs/2026-11-29-issue-447-start-the-interactive-implementation-worker-with-design.md`](../specs/2026-11-29-issue-447-start-the-interactive-implementation-worker-with-design.md)

## Plan inputs

- The spec above, with its inline visual explanation. It has no mockup and no
  HTML companion.
- Issue #447 and its comments.

## Global Constraints

- Send `context: "fresh"` explicitly. Do not omit the field.
- Do not change the task text. It stays `launch.envelope`.
- Do not change fork deduplication in `src/kernel/issue-cost.ts`,
  `src/kernel/unfinished-runs.ts`, or `src/kernel/retro-sources.ts`.
- Keep the `Start Issue run #N.` message in `openIssueConsoleSession`.
- Do not edit historical plans or specs.

## Review Focus

- A user setting `defaultSubagentContext: "fork"` must not turn the worker back
  into a fork. The explicit `"fresh"` covers this. The spawn test pins the exact
  parameter.
- A guidance resume must still continue the same worker. The existing test
  "resume uses previous id and fresh fallback rather than stale output" in
  `src/console/worker-launcher.test.ts` covers the launcher side. pi-subagents
  resumes from the child session file for every context mode.
- No remaining source or test may still assert or describe a forked worker. Task
  1 Step 6 checks `src/console` and the managed agent template with a search.
- A resume against real pi-subagents is not tested. In the next Interactive
  Issue run, if a guidance resume or a Result reminder occurs, check that the
  resumed worker continues the same conversation.

---

### Task 1: Spawn the worker with fresh context

**Files:**

- Modify: `src/console/subagents-client.ts` (`spawnWorker`)
- Modify: `src/console/subagents-client.test.ts` (spawn test)
- Modify: `src/console/console-session.ts` (comment above `appendMessage`)
- Modify: `src/console/console-session.test.ts` (remove the fork test)
- Modify: `src/cli/commands/init/agent-dir.ts` (`IMPLEMENTATION_TEMPLATE`)

**Interfaces:**

- Consumes: nothing new.
- Produces: `SubagentsClient.spawnWorker(input)` keeps its signature and return
  type, `Promise<string>`. Only the `spawn` parameters change.

- [ ] **Step 1: Change the spawn test to expect fresh context**

In `src/console/subagents-client.test.ts`, rename the test
`"spawn sends a forked worker and returns the async id"` to
`"spawn sends a fresh-context worker and returns the async id"`. In its
`assert.deepEqual` of `bus.requests.at(-1)?.params`, change `context: "fork"` to
`context: "fresh"`. Keep every other expected field.

- [ ] **Step 2: Run the test to verify it fails**

Run:
`node --test --test-name-pattern="fresh-context worker" src/console/subagents-client.test.ts`

Expected: FAIL. The actual params have `context: "fork"`.

- [ ] **Step 3: Send fresh context in `spawnWorker`**

In `src/console/subagents-client.ts`, change `context: "fork"` to
`context: "fresh"` in the `spawn` request of `spawnWorker`. Add a one-line
comment: the worker needs only the envelope, and an explicit value stops agent
or user defaults from choosing another context. Do not use the word "fork" in
this comment, because Step 6 searches for it.

- [ ] **Step 4: Run the test to verify it passes**

Run:
`node --test --test-name-pattern="fresh-context worker" src/console/subagents-client.test.ts`

Expected: PASS.

- [ ] **Step 5: Remove the fork-only test and comment**

In `src/console/console-session.test.ts`, delete the test
`"a fresh issue entering implementation can fork before any provider response"`.
That test imports its helpers dynamically, so no top-level import goes away. In
the first test, change the comment
`// The genuine start request persists the path before replacement/forking.` to
`// The genuine start request persists the path before replacement.` On current
main, the next lines are a `// Pi reopens a switched session…` comment and a
`keepSessionInOwnDir(...)` call. If the branch contains them, or a merge with
main conflicts here, keep them next to the shortened comment.

In `src/console/console-session.ts`, replace the two comment lines above
`appendMessage` with this comment, and keep the `appendMessage` call:

```ts
// Record the actual CLI/slash-command request, without starting a model turn.
// A conversation message also makes Pi write the session file, which
// reopening and newest-session selection need.
```

In `src/cli/commands/init/agent-dir.ts`, delete the sentence
`The conversation before it is context only.` from `IMPLEMENTATION_TEMPLATE`.
The body becomes:

```text
Follow the Patchmill envelope in your task. It defines the work, the rules, and
the final JSON result.
```

- [ ] **Step 6: Check that no forked-worker reference remains**

Run: `rg -n -i "fork" src/console`

Expected: no output, except the doc comment of `keepSessionInOwnDir` in
`src/console/console-session.ts` when the branch contains it. That comment names
Pi's `/fork` slash command, not the worker. Keep it.

Run: `rg -n "context only" src/cli/commands/init/agent-dir.ts`

Expected: no output.

- [ ] **Step 7: Run the repository checks**

If the worktree has no `node_modules`, run `npm ci` first. The `pretest` script
runs `npm ls` and fails without installed dependencies.

Run: `npm test`

Expected: all tests pass, with no type errors.

Run: `npm run lint`

Expected: exit code 0.

- [ ] **Step 8: Commit**

```bash
git add src/console/subagents-client.ts src/console/subagents-client.test.ts \
  src/console/console-session.ts src/console/console-session.test.ts \
  src/cli/commands/init/agent-dir.ts
git commit -m "fix(console): start the implementation worker with fresh context"
```

## Verification choice

The spawn test is an API contract test with pi-subagents, so it passes the
Testing Value Gate. No test asserts the comments, the agent template sentence,
or tokens. The searches in Step 6 and the full suite verify the cleanup. The
next Interactive Issue run gives the token evidence.

## Visual explanation

One task, in this order:

```text
Task 1
├── Step 1–2  spawn test expects "fresh" → fails
├── Step 3–4  spawnWorker sends "fresh" → passes
├── Step 5    remove fork-only test, comment, and agent sentence
├── Step 6    search: no "fork" in src/console, no "context only"
├── Step 7    npm test, npm run lint
└── Step 8    commit
```

## Planning review

### Review 1: combined spec and plan

- Scope: combined pass of the spec and the plan (other document: the spec). No
  gate applies, so both documents cross the review boundary together at the
  start of implementation.
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `016031c320d75a497c148b3f5ccc0cccfac8d9a0`.
- Reviewed body SHA-256: the initial pass read the first draft, which was not
  hashed. The confirmation pass read the final bodies below.
- Specification body SHA-256 compared with the plan:
  `1d978695f6dbf6a108c78c91f9d72a0508bed1eec594cbc13adbc316d306d704`.
- Survey: the reviewer traced `createWorkerLauncher` to
  `SubagentsClient.spawnWorker`, the envelope from `renderRunEnvelope`, the
  pi-subagents context resolution, resume from the child session file, the
  supervisor channel, and the fork deduplication in `src/kernel`. All seven
  planner claims held. No architecture change.
- Findings:
  - S1, suggestion: the managed worker agent template still says "The
    conversation before it is context only." Accepted: the spec adds a section,
    and plan Task 1 removes the sentence and searches for it.
  - S2, suggestion: the new Console session comment must keep the persistence
    reason. Accepted: spec and plan Step 5 keep it.
  - S3, suggestion: resume is checked only against a fake. Accepted: the spec
    Verification and the plan Review Focus add a manual check in the next
    Interactive Issue run.
  - Minor: plan Step 5 asked to remove imports that do not exist. Accepted:
    removed. Minor: `npm test` needs installed dependencies. Accepted: plan Step
    7 runs `npm ci` first when `node_modules` is missing.
  - Minor: the spec diff does not show the Step 3 comment. Rejected: the
    reviewer itself noted it is not a contradiction; the diff shows only the
    behavior change.
- Inspection limits: no live pi-subagents spawn or resume; `npm test` and
  `npm run lint` were not run in the review because the worktree has no
  `node_modules`; visuals checked as source text.
- Confirmation: a fresh `reviewer` (same model and thinking) confirmed S1, S2,
  S3, and both minor corrections, with no remaining blockers.
- Final body SHA-256:
  `2c1f7f5d9d98a327bebb9cadab184205e815708ba21e7db4d7859fd4d796d65d`.
- Outcome: `ready`.

### Review 2: plan against current main

- Scope: the plan only. The spec is an unchanged input with a current, ready
  record.
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `af4d311126c96e2888c36e22e0cbc1cd16438aed` (`origin/main`), also
  compared with the branch base `016031c`.
- Reviewed body SHA-256:
  `288b96de610b02dbe267ada4746e0984454ced20e81ea21f6bc64ca54a2757c8`.
- Specification body SHA-256 compared with the plan:
  `1d978695f6dbf6a108c78c91f9d72a0508bed1eec594cbc13adbc316d306d704`.
- Survey: main added `keepSessionInOwnDir` to the Console session module, whose
  doc comment names Pi's `/fork` slash command, and added Draft handoff and Spec
  explainer facts to the envelope. The reviewer confirmed that every path,
  symbol, quoted line, test name, and command in the plan exists on main, that
  the envelope is still sufficient for a fresh worker, and that the spawn test
  fails before and passes after the change.
- Findings:
  - S1, suggestion: Step 5 edits a test line next to lines that main changed, so
    a merge can conflict. Accepted: Step 5 says to keep main's
    `keepSessionInOwnDir` lines next to the shortened comment.
- Inspection limits: no live pi-subagents spawn or resume; `npm test` and
  `npm run lint` were not run because the worktree has no `node_modules`; the
  targeted spawn test, Prettier, and markdownlint ran.
- Confirmation: not required, because the pass found no blocker.
- Final body SHA-256:
  `9adb16ec6216d2e1322f02fa2fd2cd90414d334571abfa9299d06dd7543e63de`.
- Outcome: `ready`.
