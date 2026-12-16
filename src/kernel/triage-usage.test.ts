import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FakeHost, writeFakeHostState } from "../../test-support/fake-host.ts";
import { createTriagePi } from "../../test-support/triage-fixture.ts";
import { parseConfig } from "../config/config.ts";
import { LabelWorkflowState } from "./label-workflow.ts";
import { runTriage } from "./triage.ts";

const block = () =>
  `\`\`\`json\n${JSON.stringify({ label: "agent-ready", comment: "Looks clear.", blockedBy: [] })}\n\`\`\``;

async function setup(t: TestContext, outputs: string[]) {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-triage-usage-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = join(root, "host.json");
  writeFakeHostState(state, {
    issues: [
      {
        number: 9,
        labels: [],
        title: "Fix login",
        body: "Details",
        author: "reporter",
        state: "open",
        url: "https://example.invalid/issue",
        createdAt: "2026-10-01",
        comments: [],
      },
    ],
  });
  const host = new FakeHost(state);
  const config = parseConfig({ host: { login: "owner" } });
  const stderr: string[] = [];
  const deps = {
    host,
    workflow: new LabelWorkflowState(host, config.labels),
    repoRoot: root,
    piCommand: await createTriagePi(root, outputs),
    now: () => new Date(2026, 9, 15, 12),
    output: { stdout: () => {}, stderr: (s: string) => stderr.push(s) },
  };
  return { root, deps, stderr, run: () => runTriage(config, deps, {}) };
}

/** A fake recorder that reads `source.json` when a source ends. */
function fakeUsage() {
  const ended: { dir: string; source: Record<string, unknown> }[] = [];
  return {
    ended,
    usage: {
      async sourceEnded(dir: string) {
        ended.push({
          dir,
          source: JSON.parse(
            await fs.readFile(join(dir, "source.json"), "utf8"),
          ) as Record<string, unknown>,
        });
      },
      async beforeSelection() {},
    },
  };
}

for (const mode of ["done", "failed"] as const) {
  test(`a ${mode} triage session ends its usage source`, async (t) => {
    const f = await setup(t, [block()]);
    if (mode === "failed") {
      const script = join(f.root, "fail.mjs");
      await fs.writeFile(script, "process.exitCode=1;");
      f.deps.piCommand.argsPrefix = [script];
    }
    const fake = fakeUsage();
    Object.assign(f.deps, { usage: fake.usage });
    await f.run();
    const dir = join(f.root, ".patchmill/runs/triage");
    const [run] = await fs.readdir(dir);
    assert.equal(fake.ended.length, 1);
    assert.equal(fake.ended[0]!.dir, join(dir, run!));
    assert.equal(fake.ended[0]!.source.issue, 9);
    assert.equal(fake.ended[0]!.source.pid, process.pid);
    assert.equal(typeof fake.ended[0]!.source.host, "string");
    assert.equal(
      fake.ended[0]!.source.endedAt,
      new Date(2026, 9, 15, 12).toISOString(),
    );
  });
}

test("triage still starts Pi when source.json cannot be written", async (t) => {
  const f = await setup(t, [block()]);
  const rename = fs.rename.bind(fs);
  t.mock.method(fs, "rename", (from: string, to: string) =>
    to.endsWith("source.json")
      ? Promise.reject(new Error("read-only"))
      : rename(from, to),
  );
  assert.deepEqual(await f.run(), [
    { issue: 9, status: "ready", applied: true },
  ]);
  assert.ok((await fs.readFile(join(f.root, "launches"), "utf8")).length > 0);
  assert.match(f.stderr.join("\n"), /Could not write the usage source file/);
});
