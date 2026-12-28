# Start Issue Run Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** The Console agent can start an issue's run with a tool, after the
maintainer agrees.

**Architecture:** A new module owns the tool, the recorded issue number, and the
`agent_settled` handler. The handler sends `/patchmill-issue N` as a command, so
the existing command does the switch.

**Tech Stack:** TypeScript, `node:test`, Pi extension API, `typebox`.

**Spec:**
[design](../specs/2026-12-28-issue-409-add-a-console-tool-that-lets-the-agent-start-an-design.md)

## Plan inputs

- The spec, with its inline diagram. There is no mockup and no HTML companion.
- `GLOSSARY.md`, Console agent. The entry is already changed with the spec.

## Global Constraints

- Tool name: `patchmill_start_issue_run`. Parameter: `issue`, a number.
- No confirmation dialog and no automatic start.
- No change to the behavior of `/patchmill-issue` or of the Web session.
- Exact texts:
  - `The issue number must be a positive integer.`
  - `Issue run #N starts when this turn ends. The console then switches to the session of issue #N. If the maintainer interrupts this turn, the run does not start.`

## Review Focus

Task 1 has a test for each of these cases, unless the line names Task 2:

- The maintainer presses Escape after the tool call: no run starts, also not
  after a later turn.
- The agent calls the tool twice in one turn: only the last accepted issue
  starts.
- The agent calls another tool in the same batch: the model continues, and the
  start waits until the agent settles. Task 2 has this test.
- A second turn settles after a start request: the command is sent only once.
- The agent calls the tool while stray-worker cleanup is pending: it gets the
  cleanup text.
- A refused or invalid call follows an accepted call: the accepted issue still
  starts.

## Visual explanation

```diff
 src/console/
+├── start-issue-tool.ts                  # tool, recorded number, settled handler
+├── start-issue-tool.test.ts             # checks, refusals, one start
+├── start-issue-tool-lifecycle.test.ts   # real Pi SDK, fake model
 └── extension.ts                         # one refusal rule for command and tool
 README.md                                # tool list, how to start the next issue
```

Task 1 makes the tool. Task 2 proves the switch with the real Pi SDK and needs
Task 1.

---

### Task 1: The tool

**Files:**

- Create: `src/console/start-issue-tool.ts`
- Create: `src/console/start-issue-tool.test.ts`
- Modify: `src/console/extension.ts`
- Modify: `README.md` (Interactive section)

**Interfaces:**

- Consumes: `ConsoleController.startRefusal(): string | undefined` and
  `startBlocked` in `extension.ts`.
- Produces:
  `registerStartIssueTool(pi: ExtensionAPI, startRefusal: () => string | undefined): void`

- [ ] **Step 1: Write the failing tests**

Use `createPatchmillExtension` with `fakeExtensionApi()`. Leave out `firstIssue`
except in the active-run test. Always pass `switchIssue`. Fire `session_start`
first, and `session_shutdown` in `t.after`, except where a test says otherwise.
The settled event is `api.fire("agent_settled", { aborted: false })`.

```ts
const accepted = (issue: number) =>
  `Issue run #${issue} starts when this turn ends. The console then switches to the session of issue #${issue}. If the maintainer interrupts this turn, the run does not start.`;
const command = (issue: number) => ({
  text: `/patchmill-issue ${issue}`,
  options: { expandPromptTemplates: true },
});
```

- `"the tool starts an issue once, after the turn, in a console without an issue"`:
  call with `{ issue: 10 }`. The result is `accepted(10)`, and
  `api.userMessages` is `[]`. After two settled events, `api.userMessages` is
  `[command(10)]`.
- `"the tool rejects a number that is not a positive integer"`: for each of `0`,
  `-1`, `1.5`, and `2 ** 53`, the result is
  `The issue number must be a positive integer.` After a settled event,
  `api.userMessages` is `[]`.
- `"an aborted turn cancels the start"`: call with `10`, then fire
  `agent_settled` with `{ aborted: true }`, then with `{ aborted: false }`.
  `api.userMessages` is `[]`.
- `"the last accepted issue starts"`: call with `10`, `11`, and `0`, then
  settle. `api.userMessages` is `[command(11)]`.
- `"the tool reports an active Issue run"`: `firstIssue: 9`, and a `startRun`
  that waits. The result is `An Issue run is already active.` After a settled
  event, `api.userMessages` is `[]`. Use one `t.after` hook that releases the
  run first and then fires `session_shutdown`. Shutdown waits for the active
  run.
- `"the tool reports pending and failed stray-worker cleanup"`: build the
  pending client as in
  `"pending cleanup refuses command starts until cleanup succeeds"` in
  `extension.test.ts`. During the wait, the result is
  `Stray-worker cleanup is pending. Patchmill will not start the Issue run.` In
  a `finally` block, reject the wait with `new Error("status unavailable")` and
  await `session_start`. The result is now
  `Stray-worker cleanup failed: status unavailable. Patchmill will not start the Issue run.`

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --test --test-force-exit src/console/start-issue-tool.test.ts`

Expected: each test fails with `Unknown tool patchmill_start_issue_run`.

- [ ] **Step 3: Implement `registerStartIssueTool` in
      `src/console/start-issue-tool.ts`**

- `label`: `Start an Issue run`. `parameters`:
  `Type.Object({ issue: Type.Number({ description: "The issue number." }) })`.
  `execute` checks the number, so that each invalid number gets the same text.
- `description`:
  `Start the Issue run of an issue. The console switches to that issue's session when your turn ends, as /patchmill-issue N does.`
- `promptGuidelines`, two entries:
  - ``Call `patchmill_start_issue_run` only after the maintainer agrees in this chat to start that specific issue. Never call it only because an issue exists or is ready.``
  - ``When `patchmill_start_issue_run` refuses, tell the maintainer the reason.``
- An accepted call returns `terminate: true` with its text. The other results do
  not.
- The handler of `agent_settled` clears the number first. Then, if the number
  was set and `event.aborted` is false, it calls
  `pi.sendUserMessage("/patchmill-issue N", { expandPromptTemplates: true })`.
  Add a short comment that a tool cannot switch sessions during its own turn.

- [ ] **Step 4: Register the tool in `src/console/extension.ts`**

Add `const startRefusal = () => getController().startRefusal() ?? startBlocked;`
and use it in the command handler. After `registerConsoleTools`, add
`if (options.switchIssue) registerStartIssueTool(pi, startRefusal);`.

- [ ] **Step 5: Run the console tests**

Run:
`node --test --test-force-exit src/console/start-issue-tool.test.ts src/console/extension.test.ts src/console/session-host.test.ts src/console/web-session-extension.test.ts`

Expected: all pass. The existing test in `extension.test.ts` that expects seven
tools and no `patchmill_start_issue_run` passes unchanged. It has no
`switchIssue`, as in a Web session.

- [ ] **Step 6: Update `README.md`**

- Change "The console agent uses four tools:" to "The console agent uses these
  tools:". Add this entry to the list: "`patchmill_start_issue_run`: start the
  run of another issue after you agree. It does the same as
  `/patchmill-issue <N>`."
- Change "To start another issue after the current run ends, type
  `/patchmill-issue <N>`." to "To start another issue after the current run
  ends, type `/patchmill-issue <N>`, or ask the console agent to start it."

- [ ] **Step 7: Format and commit**

```bash
npx prettier --write README.md src/console/start-issue-tool.ts src/console/start-issue-tool.test.ts src/console/extension.ts
git add README.md src/console/start-issue-tool.ts src/console/start-issue-tool.test.ts src/console/extension.ts
git commit -m "feat(console): let the agent start an issue's run"
```

### Task 2: Prove the switch with the real Pi SDK

**Files:**

- Create: `src/console/start-issue-tool-lifecycle.test.ts`

**Interfaces:**

- Consumes: the tool from Task 1, and `createConsoleSessionHost`.
- Produces: nothing for other tasks.

- [ ] **Step 1: Write the tests**

Write one test function and register it for two cases:

| Case     | Tool calls in the first response                                  | Expected `callCount` |
| -------- | ----------------------------------------------------------------- | -------------------- |
| `single` | `patchmill_start_issue_run` with `{ issue: 10 }`                  | 1                    |
| `mixed`  | the same call, then `patchmill_run_status` with `{}`, in an array | 2                    |

Names: `"an agent's start request switches sessions after the turn (single)"`,
and the same with `(mixed)`. Copy the structure of
`src/console/session-switch-lifecycle.test.ts`: the child process, the cleared
environment, the host, the runtime, `bindExtensions`, and `setRebindSession`.
Each case gets its own child process: set `PATCHMILL_START_TOOL_CHILD` to the
case name. In a child, register only the test of that case. Leave out its
worker-stop assertion, which that file already covers. Make these changes:

- Add a fake model as in the last test of
  `src/pi/command-timeout-extension.test.ts`: `fauxProvider` from
  `@earendil-works/pi-ai`, and a `ModelRuntime` with `registerNativeProvider`
  and `setRuntimeApiKey`. Give `modelRuntime` to `createAgentSessionServices`,
  and `model` to `createAgentSessionFromServices`.
- Replace the direct command call with this turn:

```ts
faux.setResponses([
  fauxAssistantMessage(toolCalls, { stopReason: "toolUse" }),
  fauxAssistantMessage("Done."),
]);
await runtime.session.prompt("Yes, start issue 10.");
assert.equal(faux.state.callCount, expectedCalls);
assert.deepEqual(started, [9, 10]);
assert.equal(
  runtime.session.sessionManager.getSessionDir(),
  join(root, "runs/issue-10/console"),
);
```

At the end, release run 10, shut down the host, dispose the runtime, and assert
that `errors` is `[]`.

- [ ] **Step 2: Run the tests**

Run:
`node --test --test-force-exit src/console/start-issue-tool-lifecycle.test.ts`

Expected: PASS for both cases. Task 1 already has the code. To prove that the
tests can fail, remove `terminate: true` for one run. In the `single` case,
`callCount` is then 2, and the test fails. Put `terminate: true` back.

- [ ] **Step 3: Run the full checks**

Run: `npm test && npm run lint`

Expected: no failed tests and no lint errors.

- [ ] **Step 4: Commit**

```bash
git add src/console/start-issue-tool-lifecycle.test.ts
git commit -m "test(console): prove the agent's start request switches sessions"
```

## Planning review

- **Scope:** this document, together with the specification.
- **Reviewer:** agent `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking
  level medium, from the configuration. Base revision `b1aa63f`.
- **Reviewed body SHA-256:** specification
  `624f6fb41144dd02bcbdc1c5f9c9a9098e01c1d206958be7ce16157414475cd0`, plan
  `fb2de659c132e16823c78c917a5eff853c9a1a1d8c0173173397c38d43a3edd9`.
- **Survey:** the new module hides validation, the pending number, and the
  delayed command behind one function. Pi runs the command after the agent
  settles, so the switch does not deadlock. Only the terminal console supplies
  `switchIssue`.
- **Findings:**
  - B1, `terminate` is only a hint: accepted. The specification describes mixed
    batches and queued messages. The plan has a test for a mixed batch.
  - S1, order of the test teardown: accepted. The plan gives the order.
  - S2, the switch does not take the Console session lock: accepted. The
    specification names this existing limit.
- **Confirmation:** B1, S1, and S2 resolved. No new blocker.
- **Inspection limits:** read-only. The reviewer did not run the planned tests
  or repeat the throwaway test.
- **Final body SHA-256:** specification
  `4241e32fcd7a4fdc3b4486bacd57d8ec38b8ef6454b2076adf4d564301c8935a`, plan
  `b82e4e6c3c92ef746b6382e99983f586cfdded47bf7605121a0ec3cbfe604d12`.
- **Outcome:** `ready`.
