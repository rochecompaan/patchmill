import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const BLOCKING_STDIO = new URL("./test-blocking-stdio.mjs", import.meta.url)
  .href;
const REPORTER = new URL("./test-file-completion-reporter.mjs", import.meta.url)
  .href;

const passing = 'import { test } from "node:test"; test("a", () => {});';
const exitsEarly =
  'import { test } from "node:test"; test("a", () => {}); test("b", () => process.exit(0)); test("c", () => {});';
const manyTests =
  'import { test } from "node:test"; for (let i = 0; i < 400; i++) test(`t${i}`, () => {});';

async function fixture(t, files) {
  const directory = await mkdtemp(join(tmpdir(), "patchmill-completion-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files)) {
    await writeFile(join(directory, name), source);
  }
  return directory;
}

function run(cwd, args, { env = {}, onData } = {}) {
  const inherited = { ...process.env };
  // With this variable, a nested runner acts as a child of the outer runner.
  delete inherited.NODE_TEST_CONTEXT;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...inherited, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    });
    let stdout = "";
    let stderr = "";
    // The output of a test file process is binary.
    child.stdout.setEncoding("latin1").on("data", (chunk) => {
      stdout += chunk;
      onData?.();
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function runSuite(cwd) {
  return run(cwd, [
    "--test",
    "--test-force-exit",
    `--test-reporter=${REPORTER}`,
    "--test-reporter-destination=stdout",
    "*.test.mjs",
  ]);
}

test("a run in which every file finishes passes", async (t) => {
  const cwd = await fixture(t, { "a.test.mjs": passing });
  const result = await runSuite(cwd);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^All 1 test files reported completely\.$/m);
});

test("files that exit early or never use the test runner fail the run and are named", async (t) => {
  const cwd = await fixture(t, {
    "a.test.mjs": passing,
    "early.test.mjs": exitsEarly,
    "empty.test.mjs": "",
  });
  const result = await runSuite(cwd);
  assert.equal(result.code, 1, result.stderr);
  assert.match(
    result.stdout,
    /^2 of 3 test files did not report completely:$/m,
  );
  assert.match(result.stdout, /\/early\.test\.mjs$/m);
  assert.match(result.stdout, /\/empty\.test\.mjs$/m);
  assert.doesNotMatch(result.stdout, /\/a\.test\.mjs$/m);
});

test("a run without test files fails", async (t) => {
  const cwd = await fixture(t, {});
  const result = await runSuite(cwd);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /^No test file ran\.$/m);
});

test("a force-exited file delivers all of its output to a slow reader", async (t) => {
  const cwd = await fixture(t, { "many.test.mjs": manyTests });
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const result = await run(
    cwd,
    [`--import=${BLOCKING_STDIO}`, "--test-force-exit", "many.test.mjs"],
    {
      // The file then acts as a child of the test runner.
      env: { NODE_TEST_CONTEXT: "child-v8" },
      onData: () => Atomics.wait(pause, 0, 0, 100),
    },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /test:summary/);
});
