# Issue #445 implementation plan: npm test passes with inherited command timeout variables

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Use `- [ ]` checkboxes to track progress.

**Goal:** The fake-Pi wrapper must not override variables from the launch
environment. Then `npm test` passes inside a Patchmill agent session.

**Architecture:** Test-fixture change only. `createGitFixture` returns its
fixture-owned Git variables as `gitEnv`. The `setupRun` wrapper applies
`gitEnv`, not the full `process.env` snapshot. No production code changes.

**Tech stack:** TypeScript, `node:test`.

## Inputs

- Spec:
  [`docs/specs/2026-11-29-issue-445-npm-test-fails-inside-patchmill-agent-sessions-b-design.md`](../specs/2026-11-29-issue-445-npm-test-fails-inside-patchmill-agent-sessions-b-design.md)
- Spec visual explanation: the inline Mermaid diagram and diff in its
  `## Visual explanation` section. There are no mockups or HTML companions.

## Files

- Modify: `src/kernel/run-once-output.test.ts` (test "a phase session gets the
  configured command limits").
- Modify: `test-support/git-fixture.ts` (`createGitFixture`).
- Modify: `test-support/run-once-fixture.ts` (`setupRun` wrapper).

## Prerequisite

Install the dependencies in the worktree first with `npm ci`, unless
`node_modules` already exists. Each command below needs them.

## Task 1: Make the regression test independent of the caller environment

- [ ] **Step 1: Set decoy inherited values in the test.** At the start of "a
      phase session gets the configured command limits", before `setupRun`, save
      the current values of `PATCHMILL_COMMAND_TIMEOUT_SECONDS` and
      `PATCHMILL_MAX_COMMAND_TIMEOUT_SECONDS`. Set them to `"1234"` and
      `"4321"`. Register `t.after` to restore each saved value, or to delete the
      variable if it was not set. Import `COMMAND_TIMEOUT_ENV` and
      `MAX_COMMAND_TIMEOUT_ENV` from `../pi/command-timeout-extension.ts` for
      the names, and use them in `printEnv` too.

```ts
const inherited = {
  [COMMAND_TIMEOUT_ENV]: "1234",
  [MAX_COMMAND_TIMEOUT_ENV]: "4321",
};
for (const [name, value] of Object.entries(inherited)) {
  const saved = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  });
}
```

- [ ] **Step 2: Run the test and see it fail.**

```bash
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 env -u PATCHMILL_COMMAND_TIMEOUT_SECONDS -u PATCHMILL_MAX_COMMAND_TIMEOUT_SECONDS \
  node --test --test-name-pattern="configured command limits" src/kernel/run-once-output.test.ts
```

Expected: FAIL. The log has `1234\n4321`, not `120\n0`.

## Task 2: Apply only fixture-owned variables in the wrapper

- [ ] **Step 1: Return `gitEnv` from `createGitFixture`.** Move the six Git
      variables into a `gitEnv` record. Build `env` as
      `{ ...snapshot, ...gitEnv }`, so `env` keeps its current value. Add
      `gitEnv: Record<string, string>` to the return type and return it.
- [ ] **Step 2: Use `gitEnv` in the `setupRun` wrapper.** In
      `test-support/run-once-fixture.ts`, change the wrapper's `Object.assign`
      payload from `{ ...f.env, ... }` to
      `{ ...f.gitEnv, PATCHMILL_FAKE_PI_SCRIPT: script, PATCHMILL_FAKE_HOST_STATE: stateFile }`.
      Do not change the `runner`, which still uses `f.env`.
- [ ] **Step 3: Run the test and see it pass.** Use the command from Task 1
      Step 2. Expected: PASS.

## Task 3: Verify the full suite and commit

- [ ] **Step 1: Run the full suite without the variables.**

```bash
env -u PATCHMILL_COMMAND_TIMEOUT_SECONDS -u PATCHMILL_MAX_COMMAND_TIMEOUT_SECONDS npm test
```

- [ ] **Step 2: Run the full suite with the variables set.**

```bash
PATCHMILL_COMMAND_TIMEOUT_SECONDS=1200 PATCHMILL_MAX_COMMAND_TIMEOUT_SECONDS=1500 npm test
```

Expected: both runs pass. Then run `npm run lint`. It runs Prettier, ESLint and
markdownlint.

- [ ] **Step 3: Commit.**

```bash
git add test-support/git-fixture.ts test-support/run-once-fixture.ts src/kernel/run-once-output.test.ts
git commit -m "test: keep launch command limits in the fake Pi wrapper (#445)"
```

## Verification choice

The changed test proves the precedence contract for this bug fix: a configured
limit wins over an inherited value. It passes the Testing Value Gate. No other
new tests are needed. The two full-suite runs prove the issue's acceptance
criterion.

## Visual explanation

Task order and ownership:

```text
Task 1  run-once-output.test.ts   decoy inherited values  -> test fails (red)
  └─ Task 2  git-fixture.ts        return gitEnv
       └─    run-once-fixture.ts   wrapper applies gitEnv  -> test passes (green)
            └─ Task 3  npm test with and without the variables, lint, commit
```

## Planning review

### Pass 1 (combined: spec and plan)

- Scope: spec and plan together, at the start of implementation (no gates).
  Other document in scope: the spec.
- Reviewer: canonical `reviewer`, model `claude-bridge/claude-opus-5-5`,
  thinking `high`. Base revision `27f23cdefd11d135db6baf79b83506159a9f8749`.
- Reviewed body SHA-256: spec
  `7962a37b7c0f2c2d1da5b777e4a4c56d1ce85d204a3a30002b6eb09096fbf62a`, plan
  `034b55ef7082779804eff68de70e9037c905549d1c7f230fc8261e26c56a6cd3` (after
  accepted suggestions; the reviewer saw the earlier text).
- Specification compared with the plan:
  `7962a37b7c0f2c2d1da5b777e4a4c56d1ce85d204a3a30002b6eb09096fbf62a`.
- Survey: the reviewer confirmed that production precedence is correct
  (`src/kernel/launch.ts`, `pi-rpc.ts`, `pi-rpc-interactive.ts`,
  `pi-supervisor.ts` spawn with `{ ...process.env, ...options.env }`). It
  confirmed that the `setupRun` wrapper overwrites the launch environment with
  the `createGitFixture` snapshot. It reproduced the failure in this session:
  2041 of 2042 tests passed, and the only failure was this test.
- Findings:
  - S1 (suggestion, spec): wrong `src/pi/` paths for the launch modules.
    Accepted: the spec now cites `src/kernel/` and `src/kernel/launch.ts`.
  - S2 (suggestion, spec and plan): decoys `1200`/`1500` equal the built-in
    limits. Accepted: the decoys are now `1234`/`4321`.
  - S3 (suggestion, plan): the commands need installed dependencies. Accepted:
    the plan has a prerequisite step for `npm ci`.
- Blockers: none. No confirmation pass was required.
- Inspection limits: the reviewer did not run the post-fix state, lint or type
  checks. It ran tests from the main checkout at the same base.
- Final body SHA-256: spec
  `7962a37b7c0f2c2d1da5b777e4a4c56d1ce85d204a3a30002b6eb09096fbf62a`, plan
  `034b55ef7082779804eff68de70e9037c905549d1c7f230fc8261e26c56a6cd3`.
- Outcome: `ready`.
