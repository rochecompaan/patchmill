import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { readIssueCostReport } from "../../../kernel/issue-cost.ts";
import { upsertRunCostSection } from "../../../kernel/pr-cost.ts";
import { runCommand } from "../../../process/command.ts";
import { main } from "./main.ts";

async function harness(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ paths: { runsDir: "owned-runs" } }),
  );
  const issueDir = join(root, "owned-runs", "issue-7");
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    root,
    issueDir,
    stdout,
    stderr,
    async attempt(runId: string, withResult = true) {
      const sessions = join(issueDir, runId, "sessions", "1");
      await mkdir(sessions, { recursive: true });
      if (withResult)
        await writeFile(
          join(issueDir, runId, "result.json"),
          JSON.stringify({ sessions: [{ phase: "planning" }] }),
        );
      await writeFile(
        join(sessions, "usage.jsonl"),
        [
          {
            message: {
              model: "priced|model",
              usage: { input: 1200, output: 30, cost: { total: 0.25 } },
            },
          },
          { message: { model: "free", usage: { input: 5, output: 2 } } },
        ]
          .map((record) => JSON.stringify(record))
          .join("\n"),
      );
    },
    run(args: string[]) {
      stdout.length = 0;
      stderr.length = 0;
      return main(args, {
        repoRoot: root,
        output: {
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
      });
    },
  };
}

// A second renderer would let the script output drift from the PR section.
test("cost markdown equals the kernel section without markers", async (t) => {
  const h = await harness(t);
  await h.attempt("20261201-100000-aaaa");
  const report = await readIssueCostReport(h.issueDir);
  assert.ok(report);
  const section = upsertRunCostSection("", report).split("\n");
  assert.equal(await h.run(["--issue", "7"]), 0);
  assert.deepEqual(h.stderr, []);
  assert.equal(h.stdout.join("\n"), section.slice(2, -2).join("\n"));
  assert.match(h.stdout[0]!, /^## Patchmill run cost/);
});

test("cost --json prints issue, rows and total", async (t) => {
  const h = await harness(t);
  await h.attempt("20261201-100000-aaaa");
  const report = await readIssueCostReport(h.issueDir);
  assert.equal(await h.run(["--json", "--issue", "7"]), 0);
  assert.deepEqual(JSON.parse(h.stdout.join("\n")), { issue: 7, ...report });
});

test("cost without a run folder prints nothing", async (t) => {
  const h = await harness(t);
  assert.equal(await h.run(["--issue", "7"]), 0);
  assert.deepEqual(h.stdout, []);
  assert.deepEqual(h.stderr, ["Issue #7 has no recorded session usage."]);
  assert.equal(await h.run(["--issue", "7", "--json"]), 0);
  assert.deepEqual(h.stdout, ["null"]);
  assert.deepEqual(h.stderr, ["Issue #7 has no recorded session usage."]);
});

// A partial report during an active attempt would understate the cost.
test("cost fails during an active Run attempt", async (t) => {
  const h = await harness(t);
  await h.attempt("20261201-100000-aaaa");
  await h.attempt("20261202-100000-bbbb", false);
  assert.equal(await h.run(["--issue", "7"]), 1);
  assert.deepEqual(h.stdout, []);
  assert.equal(h.stderr.length, 1);
  assert.match(
    h.stderr[0]!,
    /^Issue #7: cost report unavailable: Run metadata unavailable/,
  );
});

test("cost rejects bad arguments", async (t) => {
  const h = await harness(t);
  for (const args of [
    [],
    ["--issue", "0"],
    ["--issue"],
    ["--issue", "7", "--yaml"],
    ["--issue", "7", "--issue", "7"],
    ["--issue", "7", "--json", "--json"],
  ]) {
    assert.equal(await h.run(args), 1, args.join(" "));
    assert.match(h.stderr.join("\n"), /Usage: patchmill cost/);
    assert.deepEqual(h.stdout, []);
  }
  assert.equal(await h.run(["--help"]), 0);
  assert.match(h.stdout.join("\n"), /Usage: patchmill cost/);
});

test("registered cost help works without repository configuration", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-cost-help-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await runCommand(
    process.execPath,
    [join(process.cwd(), "bin/patchmill.ts"), "cost", "--help"],
    { cwd: root },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Usage: patchmill cost/);
  assert.equal(result.stderr, "");
});
