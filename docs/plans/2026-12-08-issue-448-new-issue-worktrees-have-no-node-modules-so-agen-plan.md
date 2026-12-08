# Setup hook for issue worktrees Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Run a configured setup hook once in each issue worktree before its
first phase session, and tell the agent the result in the envelope.

**Architecture:** A new kernel module, `src/kernel/worktree-setup.ts`, runs
`bash <setupHook>` in a worktree, records success in a marker in the worktree's
Git admin directory, and returns `succeeded` or `failed`. `runOneIssue` calls it
before each phase session, and the run envelope states the result.

**Tech Stack:** TypeScript on Node (`node --test`), Git, Bash.

**Spec:**
[`docs/specs/2026-12-08-issue-448-new-issue-worktrees-have-no-node-modules-so-agen-design.md`](../specs/2026-12-08-issue-448-new-issue-worktrees-have-no-node-modules-so-agen-design.md)

**Inputs:** the spec above, its inline Visual explanation, and `GLOSSARY.md`
(**Setup hook**). The spec has no mockup and no Spec explainer.

## Global Constraints

- Config key: top-level optional `setupHook?: string`.
- Errors: `Invalid type for setupHook` (non-string, from the schema);
  `Invalid value for setupHook: use a script path, or omit it` (empty or
  whitespace only).
- Command: `bash <hook>` with `cwd` = the worktree; the path is relative to the
  worktree root.
- Marker: `git -C <worktree> rev-parse --git-path patchmill-setup.json`, content
  `{ "version": 1, "hook": "<hook>" }`.
- Log: `<runDir>/worktree-setup.log`.
- Timeout: `pi.maxCommandTimeoutMinutes`, else `pi.commandTimeoutMinutes`, else
  none (0 = none).
- Reasons: `exit code N`; `timed out after N minutes`.
- Progress lines: `Worktree setup: running bash <hook>`, `Worktree setup: done`,
  `Worktree setup failed: <reason>. Log: <logPath>`.
- Envelope lines: copy them exactly from the spec section "Envelope fact".
- A hook failure never stops the run. Only the run's abort signal throws.
- The hook runs in its own process group; a timeout or an abort kills the group.
- The hook is plain `npm ci`, without `--ignore-scripts` (maintainer decision).

## Review Focus

1. A hook that fails on every Run attempt: each new Run attempt runs it once,
   and each loop pass in one Run attempt reuses the cached failure (Task 3 test
   "caches a failure within one instance").
2. A worktree that existed before this change, without a marker: the next phase
   session runs the hook (Task 5 test "runs the setup hook before the first
   session").
3. A run that stops at a gate or review wait without a session: no hook runs
   (Task 5 test "does not run the hook without a phase session").
4. The marker never shows as a change in the worktree, so dirty checks and
   merged cleanup stay correct (Task 3 test "keeps the marker out of git
   status").
5. A user stop during a long `npm ci`: the whole process group stops, the run
   pauses through the abort path, and no failed setup is recorded (Task 3 test
   "throws on run abort").

---

### Task 1: `setupHook` configuration

**Files:**

- Modify: `src/config/config.ts` (type, schema, check)
- Test: `src/config/config.test.ts`

**Interfaces:**

- Produces: `PatchmillConfig["setupHook"]?: string`.

- [ ] **Step 1: Write the failing tests** in `src/config/config.test.ts`:
  - `parseConfig({ setupHook: 3 })` throws `ConfigError` with message
    `Invalid type for setupHook`.
  - `parseConfig({ setupHook: "  " })` throws
    `Invalid value for setupHook: use a script path, or omit it`.
  - `parseConfig({ setupHook: "scripts/setup-worktree.sh" }).setupHook` equals
    `"scripts/setup-worktree.sh"`; `parseConfig({}).setupHook` is `undefined`.
- [ ] **Step 2: Run** `node --test src/config/config.test.ts`. Expected: the new
      tests fail.
- [ ] **Step 3: Implement.** Add `setupHook?: string` next to `cleanupHook`, the
      schema entry `{ path: "setupHook", kind: "string" }`, and the empty-string
      check in `parseConfig`.
- [ ] **Step 4: Run** `node --test src/config/config.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(config): add the setupHook option`.

### Task 2: Kill the whole process group on abort

**Files:**

- Modify: `src/process/command.ts`
- Test: `src/process/command.test.ts`

**Interfaces:**

- Produces: `CommandRunOptions.processGroup?: boolean`.

- [ ] **Step 1: Write the failing test**
      `"processGroup abort kills a grandchild"`: run `bash -c "sleep 30 & wait"`
      with `processGroup: true` and `signal: AbortSignal.timeout(200)`. Assert
      `code === -1` and that the call resolves in less than 5000 ms.
- [ ] **Step 2: Run** `node --test src/process/command.test.ts`. Expected: FAIL
      (it resolves after about 30 s, or the test times out).
- [ ] **Step 3: Implement.** With `processGroup`, spawn with `detached: true`
      and without `signal`. Add an abort listener that calls
      `process.kill(-child.pid, "SIGKILL")` (ignore `ESRCH`), and remove the
      listener on `close`. If the signal is already aborted, kill at once.
      Without `processGroup`, keep the current code path.
- [ ] **Step 4: Run** `node --test src/process/command.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(process): kill a command's process group on abort`.

### Task 3: The Worktree setup module

**Files:**

- Create: `src/kernel/worktree-setup.ts`
- Test: `src/kernel/worktree-setup.test.ts`

**Interfaces:**

- Consumes: `CommandRunner` from `src/process/command.ts`, and `processGroup`
  from Task 2.
- Produces, exactly as in the spec section "The Worktree setup module":
  `type WorktreeSetup`, `type WorktreeSetupDeps`, and
  `createWorktreeSetup(deps): { ensure(worktree: string): Promise<WorktreeSetup> }`.
  Also `setupTimeoutMinutes(pi: PatchmillConfig["pi"]): number`, which returns
  the cap, else the default, else 0.

- [ ] **Step 1: Write the failing tests.** Use `createGitFixture` from
      `test-support/git-fixture.ts`, as `src/kernel/git.test.ts` does. Commit
      the hook scripts in the repository first, then create a linked worktree
      with `git worktree add`, so the scripts are tracked there. Make each
      script append a line to a counter file outside the worktree, so a test can
      count runs.
  - `"runs the hook once and writes a marker"`: first `ensure` returns
    `{ status: "succeeded", hook }`, counter = 1; a new instance's `ensure`
    returns `succeeded`, counter stays 1.
  - `"caches a failure within one instance"`: script `exit 3`; `ensure` returns
    `{ status: "failed", reason: "exit code 3", logPath }`; a second `ensure` on
    the same instance leaves the counter at 1; a new instance runs it again
    (counter = 2). The log contains the worktree path, `bash <hook>`, and the
    script's stdout and stderr.
  - `"fails for a missing script"`: `status` is `failed`, no marker.
  - `"fails on timeout"`: script `sleep 30 & wait`, `timeoutMinutes: 0.01`;
    reason is `timed out after 0.01 minutes`, and `ensure` settles in less than
    5000 ms.
  - `"treats a corrupt marker as absent"`: write `not json` to the marker path;
    `ensure` runs the hook and returns `succeeded`.
  - `"runs again for a changed hook path"`: success with hook A, then a new
    instance with hook B runs B.
  - `"keeps the marker out of git status"`: after success,
    `git status --porcelain` in the worktree is empty.
  - `"throws on run abort"`: script `sleep 30 & wait`; abort the signal after
    the start; `ensure` rejects in less than 5000 ms and writes no marker.
  - `setupTimeoutMinutes`: `{max 25, default 20}` gives 25;
    `{max 0, default 20}` gives 20; `{0, 0}` gives 0.
- [ ] **Step 2: Run** `node --test src/kernel/worktree-setup.test.ts`. Expected:
      FAIL, module not found.
- [ ] **Step 3: Implement** `src/kernel/worktree-setup.ts`. Keep the cache in a
      `Map<string, WorktreeSetup>` keyed by the worktree path. Combine the run
      signal and `AbortSignal.timeout(minutes * 60_000)` with `AbortSignal.any`.
      Tell a timeout from a run abort by `deps.signal?.aborted`. Pass
      `processGroup: true` to the runner. Resolve the `--git-path` output
      against the worktree when it is relative. Append to the log with
      `fs.appendFile`, and create its directory first.
- [ ] **Step 4: Run** `node --test src/kernel/worktree-setup.test.ts`. Expected:
      PASS.
- [ ] **Step 5: Commit** with the message
      `feat(kernel): add the worktree setup module`.

### Task 4: The Worktree setup envelope fact

**Files:**

- Modify: `src/kernel/envelope.ts`, `src/kernel/run-envelope.md` only if the
  fact needs its own placeholder
- Test: `src/kernel/envelope.test.ts`

**Interfaces:**

- Consumes: `WorktreeSetup` from Task 3.
- Produces: `RunEnvelopeInput.worktreeSetup?: WorktreeSetup`.

- [ ] **Step 1: Write the failing tests** in `src/kernel/envelope.test.ts`, for
      a planning and an implementation envelope:
  - With `{ status: "succeeded", hook: "scripts/setup-worktree.sh" }`, the
    envelope contains the spec's succeeded line with that hook.
  - With
    `{ status: "failed", hook, reason: "exit code 1", logPath: "/r/w.log" }`, it
    contains the spec's failed line with those values.
  - Without `worktreeSetup`, it does not match `/Worktree setup/`.
  - The line appears in an interactive planning envelope too, where the Command
    timeout line is absent.
- [ ] **Step 2: Run** `node --test src/kernel/envelope.test.ts`. Expected: the
      new tests fail.
- [ ] **Step 3: Implement** `worktreeSetupFact(setup?: WorktreeSetup): string`
      in `envelope.ts`. It returns `""` or `"\n- Worktree setup: …"`. Add it to
      the Facts list after the `commandTimeout` value, outside the
      implementation-or-unattended condition.
- [ ] **Step 4: Run** `node --test src/kernel/envelope.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(kernel): state the worktree setup in the envelope`.

### Task 5: Run the hook before each phase session

**Files:**

- Modify: `src/kernel/run-once.ts`, `src/kernel/interactive-loop.ts`
  (`preparePhasePrompt`)
- Test: `src/kernel/run-once.test.ts` (or a new
  `src/kernel/run-once-setup.test.ts` if `run-once.test.ts` becomes too large
  under the `module-size` skill)

**Interfaces:**

- Consumes: `createWorktreeSetup`, `setupTimeoutMinutes` (Task 3);
  `RunEnvelopeInput.worktreeSetup` (Task 4); `config.setupHook` (Task 1).
- Produces: `preparePhasePrompt(..., conflictResolution?, worktreeSetup?)`. Add
  the new optional parameter last.

- [ ] **Step 1: Write the failing tests** with `setupRun` from
      `test-support/run-once-fixture.ts`. Set `c.config.setupHook` and seed the
      script with `c.seed`.
  - `"runs the setup hook before the first session"`: the script appends a line
    to a counter file at an absolute path in the fixture's temp directory,
    outside the repository. After a planning-then-implementation run, the
    counter is 1. The prompt (`records().prompt()`) contains
    `- Worktree setup: Patchmill ran`. `worktree-setup.log` exists in the run
    directory.
  - `"a failing setup hook does not stop the run"`: script `exit 1`. The run
    still completes its sessions as in the existing ungated test, and the prompt
    contains `- Worktree setup:` and `failed in this worktree (exit code 1)`.
  - `"does not run the hook without a phase session"`: a run that stops at a
    planning gate wait before any session leaves the counter at 0. Build the
    gate stop as `gated()` in `src/kernel/run-once-gate-wait.test.ts` does.
- [ ] **Step 2: Run** the test file. Expected: the new tests fail.
- [ ] **Step 3: Implement.** In `runOneIssue`, create one setup instance per Run
      attempt when `config.setupHook` is set. Call `ensure(facts.worktree)`
      directly before `preparePhasePrompt`, and pass the result to it.
      `preparePhasePrompt` passes it to `renderRunEnvelope`.
- [ ] **Step 4: Run** the test file and `node --test src/kernel/*.test.ts`.
      Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(kernel): run the setup hook before phase sessions`.

### Task 6: Repository hook and documentation

**Files:**

- Create: `scripts/setup-worktree.sh`
- Modify: `patchmill.config.json`,
  `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/reference/environment-and-config.md`, and the
  configuration example page if it lists every key

- [ ] **Step 1:** Add `scripts/setup-worktree.sh` with the three lines from the
      spec, and set `"setupHook": "scripts/setup-worktree.sh"`.
- [ ] **Step 2:** Add the `Setup hook` documentation that the spec section
      "Documentation" lists. Use simple English.
- [ ] **Step 3: Verify by hand.** In this worktree run
      `bash scripts/setup-worktree.sh`; expected exit 0 and a `node_modules`
      directory in the worktree. Run `node bin/patchmill.ts doctor` or the
      config load path to confirm the config parses.
- [ ] **Step 4: Commit** with the message
      `chore: set up issue worktrees with npm ci`.

No automated test covers the script text or the docs (Testing Value Gate).
Direct inspection, lint, and the manual run verify them.

### Final verification

- [ ] `npm run lint` and `npm test` pass in the worktree.
- [ ] The diff touches no `package.json` or lockfile, so the Nix build is not
      required. If it does, run the Nix build too.

## Visual explanation

```mermaid
flowchart LR
    T1[Task 1<br/>setupHook config] --> T5
    T2[Task 2<br/>process group kill] --> T3[Task 3<br/>worktree-setup.ts]
    T3 --> T4[Task 4<br/>envelope fact]
    T3 --> T5[Task 5<br/>run-once wiring]
    T4 --> T5
    T5 --> T6[Task 6<br/>repo hook + docs]
```

Tasks 1 and 2 are independent. Task 3 needs the process-group kill. Task 5 joins
the config, the module, and the envelope fact. Task 6 turns the feature on for
this repository after the code exists.

## Planning review

### Pass 1: combined spec and plan review

- **Scope:** this plan, combined with
  `docs/specs/2026-12-08-issue-448-new-issue-worktrees-have-no-node-modules-so-agen-design.md`.
- **Reviewer:** `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking
  `high`, base `61a7100c816d454e73c5fb7fa513dbf731c068b1`.
- **Reviewed body SHA-256:** not recorded for the first draft. The first pass
  reviewed the uncommitted draft before the corrections below.
- **Spec body SHA-256 compared:**
  `06dbf31e31de9db7baebb1cbb9a112ee293509542aea353bbf0cf81211e240e5`
- **Survey:** see the spec's record. Task order matches the dependencies, and
  the tests cross the module interfaces.
- **Findings:**
  - B1 (blocker): the timeout tests would pass late and hide the defect.
    **Accepted:** new Task 2 (process-group kill). The Task 3 timeout and abort
    tests use `sleep 30 & wait` and assert less than 5000 ms.
  - B2 (blocker): Prettier failed, and wrapped commit messages got extra spaces.
    **Accepted:** reformatted, with each commit message on one line.
  - S1: husky hooks. **Maintainer decision:** plain `npm ci`, recorded in Global
    Constraints.
  - S5: the `git status` test could not pass with untracked scripts.
    **Accepted:** the scripts are committed before `git worktree add`.
  - S6: `prompt()` of session 1 is not reachable. **Accepted:** reworded.
  - S7: the gate-stop test needs a model. **Accepted:** it points to `gated()`
    in `src/kernel/run-once-gate-wait.test.ts`.
  - S8: there is no module-size lint limit. **Accepted:** it refers to the
    `module-size` skill.
- **Inspection limits:** the planned code does not exist yet, so the reviewer
  ran no planned tests.
- **Confirmation:** a fresh, scoped `reviewer` pass confirmed all corrections,
  with no new blocker. Its one suggestion, N1, was a test name with extra spaces
  in Task 2. **Accepted after confirmation:** the name is now
  `"processGroup abort kills a grandchild"`. This is a text-only fix.
- **Final body SHA-256:**
  `2716ba172662b64e1dc690826385abd40db0619a509ffb2d0b906de78aa664e4`
- **Outcome:** `ready`
