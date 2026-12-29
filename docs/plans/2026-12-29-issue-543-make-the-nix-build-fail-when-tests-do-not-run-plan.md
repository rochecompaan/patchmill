# Complete Test Reporting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** `npm test` and the Nix build fail when a test file does not report all
of its tests, and test files stop losing results.

**Architecture:** An `--import` module makes the output of each test process
blocking. A second test reporter compares the files that the runner started with
the files that sent a summary.

**Tech Stack:** Node 24 `node:test`, plain `.mjs` scripts, Nix.

**Spec:**
[design](../specs/2026-12-29-issue-543-make-the-nix-build-fail-when-tests-do-not-run-design.md)

## Plan inputs

- The spec and its
  [design page](../specs/2026-12-29-issue-543-make-the-nix-build-fail-when-tests-do-not-run-design-page.html).
  There is no mockup.

## Global Constraints

- Keep `--test-timeout=120000` and `--test-force-exit`.
- Do not add a minimum number of tests.
- Do not change `nix/package.nix` or the npm dependencies.
- Exact texts:
  - `All <total> test files reported completely.`
  - `<count> of <total> test files did not report completely:`, then one path on
    each line
  - `No test file ran.`

## Review Focus

Task 1 has a test for the first four cases. Task 2 checks the last case.

- The runner reads slowly when a file exits: no result is lost.
- A test calls `process.exit(0)`, or a file is empty: the run fails and names
  only those files.
- The patterns match no file: the run fails.
- The runner gives relative file names: a complete file is still recognized.
- A test file leaks a timer: the run still ends.

### Task 1: Blocking output and the completion reporter

**Files:**

- Create: `scripts/test-blocking-stdio.mjs`
- Create: `scripts/test-file-completion-reporter.mjs`
- Test: `scripts/test-file-completion.test.mjs`

**Interfaces:**

- `test-blocking-stdio.mjs`: no exports. Its effect occurs on import.
- `test-file-completion-reporter.mjs`:
  `export default async function* (source: AsyncIterable<{ type, data }>)`,
  yields strings.

- [ ] **Step 1: Write the failing tests**

Use two helpers in the test file:

- `fixture(t, files)` writes the files to a new temporary directory, removes it
  in `t.after`, and returns its path.
- `run(cwd, args, { env, onData })` starts `process.execPath` and resolves to
  `{ code, stdout, stderr }` on `close`. Remove `NODE_TEST_CONTEXT` from the
  inherited environment first. If it stays, the nested runner acts as a child.
  Decode stdout as `latin1`, because the child protocol is binary. Set the
  `spawn` option `timeout: 30_000`, so that a hung process ends and fails the
  `code` assertion.

The first three tests run
`--test --test-force-exit --test-reporter=<reporter> --test-reporter-destination=stdout "*.test.mjs"`
with `cwd` set to the fixture. This gives relative file names.

```js
const passing = 'import { test } from "node:test"; test("a", () => {});';
const exitsEarly =
  'import { test } from "node:test"; test("a", () => {}); test("b", () => process.exit(0)); test("c", () => {});';
const manyTests =
  'import { test } from "node:test"; for (let i = 0; i < 400; i++) test(`t${i}`, () => {});';

test("a run in which every file finishes passes", async (t) => {
  // files: a.test.mjs = passing
  assert.equal(result.code, 0);
  assert.match(result.stdout, /^All 1 test files reported completely\.$/m);
});

test("files that exit early or never use the test runner fail the run and are named", async (t) => {
  // files: a.test.mjs = passing, early.test.mjs = exitsEarly,
  // empty.test.mjs = ""
  assert.equal(result.code, 1);
  assert.match(
    result.stdout,
    /^2 of 3 test files did not report completely:$/m,
  );
  assert.match(result.stdout, /\/early\.test\.mjs$/m);
  assert.match(result.stdout, /\/empty\.test\.mjs$/m);
  assert.doesNotMatch(result.stdout, /\/a\.test\.mjs$/m);
});

test("a run without test files fails", async (t) => {
  // files: none
  assert.equal(result.code, 1);
  assert.match(result.stdout, /^No test file ran\.$/m);
});

test("a force-exited file delivers all of its output to a slow reader", async (t) => {
  // files: many.test.mjs = manyTests
  // args: --import=<blocking stdio>, --test-force-exit, many.test.mjs (no --test)
  // env: NODE_TEST_CONTEXT=child-v8, so the file acts as a child of the runner
  // onData: block this process for 100 ms with Atomics.wait
  assert.equal(result.code, 0);
  assert.match(result.stdout, /test:summary/);
});
```

- [ ] **Step 2: Run the tests to make sure that they fail**

Run: `node --test --test-force-exit scripts/test-file-completion.test.mjs`

Expected: 4 failures, because the two modules do not exist.

- [ ] **Step 3: Create an empty `scripts/test-blocking-stdio.mjs` and run the
      slow reader test**

Run:
`node --test --test-force-exit --test-name-pattern="slow reader" scripts/test-file-completion.test.mjs`

Expected: FAIL on the `test:summary` assertion. This shows that the test finds
the real fault. If it passes, increase the number of tests in `manyTests`.

- [ ] **Step 4: Implement both modules**

`test-blocking-stdio.mjs`: call `stream._handle?.setBlocking?.(true)` for
`process.stdout` and `process.stderr`. Add a comment that gives the reason:
`--test-force-exit` calls `process.exit()`, which drops output that is still in
the queue. Refer to #543.

`test-file-completion-reporter.mjs`:

- On `test:enqueue` with `data.nesting === 0` and
  `resolve(data.name) === data.file`, record `data.file` as started.
- On `test:summary` with a `data.file`, record the file as complete.
- After the last event, yield the text from Global Constraints. If a file is
  incomplete or no file ran, also set `process.exitCode = 1`.

- [ ] **Step 5: Run the tests to make sure that they pass**

Run: `node --test --test-force-exit scripts/test-file-completion.test.mjs`

Expected: 4 passes.

- [ ] **Step 6: Commit**

```bash
git add scripts/test-blocking-stdio.mjs scripts/test-file-completion-reporter.mjs scripts/test-file-completion.test.mjs
git commit -m "test: detect test files that do not report completely"
```

### Task 2: Use both parts in the test scripts

**Files:**

- Modify: `package.json` (`test`, `test:cli`)
- Modify: `docs/quality-checks.md` (the Behavioral tests row)

**Interfaces:**

- Consumes: the two module paths from Task 1.

- [ ] **Step 1: Change both scripts**

In `test` and `test:cli`, put these options directly after `--test-force-exit`:

```text
--import=./scripts/test-blocking-stdio.mjs --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/test-file-completion-reporter.mjs --test-reporter-destination=stderr
```

- [ ] **Step 2: Update the documentation**

Add this sentence to the Behavioral tests row: "The run also fails when a test
file does not report completely."

- [ ] **Step 3: Run the suite and the static checks**

Run: `npm test && npm run test:cli && npm run lint`

Expected: exit code 0. Both test commands print
`All <total> test files reported completely.`

- [ ] **Step 4: Make sure that a leaked timer does not stop the run**

Create `scripts/leak-check.test.mjs` with one passing test and
`setInterval(() => {}, 1000)`. Run the `node --test` command of the `test`
script with only this file, under `timeout 30`. Expected: exit code 0 in a few
seconds. Remove the file.

- [ ] **Step 5: Make sure that the check fails the Nix build**

Create `scripts/early-exit.test.mjs` with the `exitsEarly` source and run
`git add` on it, because the flake reads only tracked files. Run
`nix build .#patchmill --no-link --print-build-logs`.

Expected: the build fails and names `scripts/early-exit.test.mjs`. Remove the
file with `git rm -f`. Make sure that `git status --short` does not show it.

- [ ] **Step 6: Run three sandbox builds**

Run `nix build .#patchmill --no-link --print-build-logs` once, then two times
with `--rebuild`.

Expected: each build passes, prints the same `tests` total, and prints that all
test files reported completely. Record the totals for the pull request.

- [ ] **Step 7: Commit**

```bash
git add package.json docs/quality-checks.md
git commit -m "test: fail npm test when a file does not report completely"
```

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
- **Design page object hash:** `015e4acd1417138fb381cdcdb2e745f68e9493c2`
- **Outcome:** `ready`
