# Issue #445: npm test passes with inherited command timeout variables

## Problem

Patchmill sets `PATCHMILL_COMMAND_TIMEOUT_SECONDS` and
`PATCHMILL_MAX_COMMAND_TIMEOUT_SECONDS` for each agent that it starts
(`commandLimitsEnv` in `src/pi/command-timeout-extension.ts`). An agent that
runs `npm test` inherits these two variables. Then one test fails:

- `src/kernel/run-once-output.test.ts`, "a phase session gets the configured
  command limits".
- The test expects `120` and `0`. It gets the inherited values, for example
  `1200` and `1500`.

`npm test` must pass inside a Patchmill agent session.

## Root cause

The production precedence is correct. `rpcModeLauncher` (`src/kernel/launch.ts`)
passes `commandLimitsEnv(limits)` as `options.env`. `src/kernel/pi-rpc.ts`,
`src/kernel/pi-rpc-interactive.ts` and `src/kernel/pi-supervisor.ts` spawn Pi
with `{ ...process.env, ...options.env }`. Thus the configured values win over
the inherited values.

The problem is in the test fixtures:

1. `createGitFixture` (`test-support/git-fixture.ts`) copies all of
   `process.env` into `f.env`. Then it adds the Git identity and Git
   configuration variables.
2. `setupRun` (`test-support/run-once-fixture.ts`) writes a fake-Pi wrapper
   script. The wrapper runs `Object.assign(process.env, f.env)` inside the child
   process.
3. Thus the wrapper writes the snapshot of the parent environment back over the
   launch environment. The inherited timeout values replace the configured
   values that the kernel gave to the child.

The child already inherits `process.env` through the launch path. The wrapper
only needs the variables that the fixture adds.

## Design

### Decision 1: the wrapper applies only fixture-owned variables

`createGitFixture` keeps its `env` field without change, because eleven call
sites use it as the full environment for Git commands. It also returns a new
field, `gitEnv`. This field holds only the variables that the fixture adds:

- `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`
- `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL`
- `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`

`env` is `{ ...process.env snapshot, ...gitEnv }`, as before.

The `setupRun` wrapper applies
`{ ...f.gitEnv, PATCHMILL_FAKE_PI_SCRIPT, PATCHMILL_FAKE_HOST_STATE }`, not
`f.env`. Thus the wrapper cannot override a variable that the launch path
provides. This is the general fix. It also protects other launch variables that
a later change can add.

The fake Pi still gets the Git identity, because the kernel's launch environment
does not contain it.

### Decision 2: no change to the `npm test` script

The `npm test` script does not remove the two variables with `env -u`. Such a
change hides the problem, and the regression test below then cannot see a
precedence failure. The fixture fix is sufficient.

### Decision 3: the regression test sets decoy inherited values

The test "a phase session gets the configured command limits" sets both
variables in `process.env` to decoy values (`1234` and `4321`) before it calls
`setupRun`. It restores the earlier values after the test. Thus the test fails
on every machine if an inherited value can override a configured value. It no
longer depends on the environment of the developer or agent.

This test proves a real precedence contract for a bug fix. It passes the Testing
Value Gate.

### Scope

- Production code does not change.
- Only `test-support/git-fixture.ts`, `test-support/run-once-fixture.ts` and
  `src/kernel/run-once-output.test.ts` change.

### Domain and architecture

This change is not architectural. It changes a test fixture and one test. It
does not change modules, interfaces, seams or domain terms in production code.
Domain modeling and codebase design do not apply.

### Frontend design

Frontend design does not apply. The change has no user-visible interface.

## Verification

- `npm test` passes without the two variables.
- `npm test` passes with
  `PATCHMILL_COMMAND_TIMEOUT_SECONDS=1200 PATCHMILL_MAX_COMMAND_TIMEOUT_SECONDS=1500`.
- The changed test fails before the fixture fix and passes after it.

## Visual explanation

Environment flow into the fake Pi child, before and after the fix:

```mermaid
flowchart LR
    P[test process.env<br/>inherited 1200/1500] --> S[createGitFixture snapshot f.env]
    P --> L[launch env<br/>process.env + commandLimitsEnv 120/0]
    L --> C[fake Pi child]
    S -- before: Object.assign f.env --> C
    G[f.gitEnv<br/>Git identity only] -- after: Object.assign gitEnv --> C
```

```diff
- Object.assign(process.env, { ...f.env, PATCHMILL_FAKE_PI_SCRIPT, PATCHMILL_FAKE_HOST_STATE })
+ Object.assign(process.env, { ...f.gitEnv, PATCHMILL_FAKE_PI_SCRIPT, PATCHMILL_FAKE_HOST_STATE })
```

## Planning review

### Pass 1 (combined: spec and plan)

- Scope: spec and plan together, at the start of implementation (no gates).
  Other document in scope: the plan.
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
