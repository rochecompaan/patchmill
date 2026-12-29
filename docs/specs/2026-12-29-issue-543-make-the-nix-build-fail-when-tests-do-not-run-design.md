# Make the Nix build fail when tests do not run

Issue: [#543](https://github.com/rochecompaan/patchmill/issues/543). Base
revision: `070b371`. Size: a small change.

## Intent

A passing `npm test` or Nix build must prove that the whole suite ran. Today a
run can lose the results of many tests and still exit with code 0.

## Cause

The Nix sandbox is not the cause. The cause is `--test-force-exit`, which #316
added so that a leaked timer cannot keep a test file active.

1. `node --test` starts one child process for each test file. The child sends
   its results to the runner through stdout, which is a pipe.
2. With `--test-force-exit`, the child calls `process.exit()` when its last test
   ends. Node does not wait until the pipe has accepted all the output.
3. If the runner is slow to read at that moment, the end of the output is lost.
4. The child exits with code 0. The runner counts only the results that arrived.
   It reports `fail 0` and `cancelled 0`, and exits with code 0.

Files with much output are affected most. A slow runner reads less often, so the
number of lost tests changes from run to run.

### Evidence

The suite at the base revision has 3438 tests in 295 files. Node was 24.15.0 in
the sandbox. Local runs used 24.15.0 and 24.22.3.

| Run of the full suite                       | Runs | Runs that lost tests | Exit code of those runs |
| ------------------------------------------- | ---- | -------------------- | ----------------------- |
| Nix sandbox, current flags                  | 3    | 1 (3373 tests)       | 0                       |
| Local, 24.15.0, current flags               | 4    | 1 (3402 tests)       | 0                       |
| Local, 24.22.3, current flags               | 6    | 2 (3418, 3417 tests) | 0                       |
| Local, 24.15.0, without the force-exit flag | 4    | 0                    | not applicable          |

- Each of the four runs lost tests from one file only: `forgejo-tea.test.ts`,
  `config.test.ts`, or `verify.test.ts` (twice). In the sandbox run,
  `verify.test.ts` reported its first 12 tests and lost its last 65.
- A script that starts one test file and reads its output slowly lost output in
  every run with the flag, on both Node versions. It lost none without the flag.
- `cancelled` was 0 in every run that lost tests. A check of `cancelled` cannot
  find this fault.

One of the four runs without the flag had two failed console lifecycle tests. No
other run had them. This investigation did not find their cause.

## Goals

- Every test file delivers all of its results, also to a slow runner.
- `npm test`, `npm run test:cli`, and the Nix build fail when a test file does
  not report completely. The output names each such file.
- A leaked timer or handle still cannot keep a test file active (#316).

## Non-goals

- A known minimum for the number of tests.
- A change to the 120-second test timeout.
- The nested `node --test` commands inside the console lifecycle tests. Each
  runs one small test and checks its own result.
- The two failed console lifecycle tests.

## Approaches

1. **Flush the output, and check each file (selected).** Keep
   `--test-force-exit`. Make the output streams of each test process blocking,
   so that `process.exit()` cannot lose output. Add a test reporter that fails
   the run when a file does not finish its report.
2. **Remove `--test-force-exit`.** This change also stops the loss. But one
   leaked timer then keeps `node --test` active without limit, which is the
   fault that #316 corrected.
3. **Compare the total with a minimum.** Each change to the suite then needs a
   new number. A minimum with a margin does not find small losses. A run lost
   only 20 tests in one case.

## Design

### Blocking output

`scripts/test-blocking-stdio.mjs` calls `setBlocking(true)` on the handles of
`process.stdout` and `process.stderr`. The test commands load it with
`--import`. Node passes this option to each test file process. If a stream has
no such handle, for example when stdout is a file, the module does nothing.

`_handle.setBlocking` is not a documented Node API. If a later Node version
removes it, the loss can return, but the check below then fails the run.

### Check of each file

`scripts/test-file-completion-reporter.mjs` is a second test reporter. The
`spec` reporter still writes the usual output to stdout. The new reporter writes
to stderr.

- The runner sends a `test:enqueue` event for each file, before the file starts.
  Its `nesting` is 0, and its `name` is the path of its `file`. The path can be
  relative.
- A test file process sends a `test:summary` event with its `file` as its last
  result. If the end of the output is lost, this event is also lost.
- A file with the first event and without the second event is incomplete.

The list of files comes from the runner, so there is no second list to maintain.

| Result                | Exit code | Text                                                           |
| --------------------- | --------- | -------------------------------------------------------------- |
| All files complete    | No change | `All 295 test files reported completely.`                      |
| Some files incomplete | 1         | `1 of 295 test files did not report completely:` and the paths |
| No test file ran      | 1         | `No test file ran.`                                            |

The check also finds a file that calls `process.exit(0)` before its last test,
and a file that never uses the test runner, such as an empty file. Node reports
both as passed today. No file in the suite has either condition.

The check looks for a missing summary, not for a low number of tests. A file
that sends a summary with 0 tests is complete. Examples are a file with an empty
`describe`, and a file whose tests are all removed by a name filter.

### Where it applies

The `test` and `test:cli` scripts in `package.json` get both parts.
`nix/package.nix` runs `npm test`, so it needs no change. CI and the upgrade
workflows also run `npm test`, so they get the same check.

`docs/quality-checks.md` gets one sentence about the check.

## Domain, architecture, and frontend

No domain term changes, and no product module changes. The change affects only
test tooling, so domain modeling and codebase design do not apply. Frontend
design does not apply, because nothing visible in a browser changes.

## Prototype results

A prototype with both parts ran the full suite four times in the Nix sandbox and
four times locally. Each run reported 3438 tests and 295 complete files, and
exited with code 0. Six local runs had only the check. One of them lost 70
tests. The check named the incomplete files and the run exited with code 1.

## Acceptance criteria

1. With blocking output, a force-exited file delivers its complete output to a
   slow reader. An automated test covers this. It fails without the module.
2. A run fails and names the file when a test file exits before its last test,
   or never uses the test runner. An automated test covers this.
3. A run without test files fails. An automated test covers this.
4. Three sandbox builds report the same number of tests, and each prints that
   all test files reported completely. The implementer runs the builds.
5. A test file with a leaked timer still exits. The implementer checks this with
   a temporary file.

## Companion artifacts

- `docs/specs/2026-12-29-issue-543-make-the-nix-build-fail-when-tests-do-not-run-design-page.html`:
  [Design page](2026-12-29-issue-543-make-the-nix-build-fail-when-tests-do-not-run-design-page.html)

## Planning review

### Combined review of the spec and the plan

- **Scope:** the spec and the plan of issue #543, together.
- **Reviewer:** `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking level medium. Base revision: `070b371`.
- **Survey:** `npm test` is the shared entry point of the Nix build, CI, and the
  upgrade workflows, so it is the correct place for the change. The two scripts
  use existing Node seams. No product architecture or domain term changes.
- **PR543-01 (blocker): accepted.** The spec and the design page said that each
  file without tests fails. A file with an empty `describe` sends a summary and
  is complete. The spec, the page, and the test in Task 1 now cover only files
  that never use the test runner.
- **PR543-02 (suggestion): accepted.** The test helper in Task 1 now has a
  30-second limit for its child process.
- **Inspection limits:** the reviewer did not run the Nix build, the full suite,
  or the proposed implementation. The initial pass did not record body hashes.
- **Confirmation:** a fresh reviewer with the same model found both corrections
  complete and found no new blocker.
- **Final spec body SHA-256:**
  `1053743054b7b7a5464efbf27b9eda18c6a76e47047615de097957c232028aa4`
- **Final plan body SHA-256:**
  `ddcc41e2edf502f49695fbfd2e741e487d5048cf6e9fe2b4c43478bc85c10fbe`
- **Outcome:** `ready`
