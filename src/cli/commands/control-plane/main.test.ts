import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { ControlPlaneError } from "../../../control-plane/client.ts";
import type { TriageLockForceReleaseResponse } from "../../../control-plane/protocol.ts";
import { operatorName } from "../../operator-name.ts";
import { main } from "./main.ts";

const USAGE = "Usage: patchmill control-plane triage release --reason <text>";

async function harness(
  t: TestContext,
  stateTracking: "labels" | "local" | "control-plane" = "control-plane",
  answer: () => Promise<TriageLockForceReleaseResponse> = async () => ({
    result: "released",
    holder: "runner-2",
  }),
) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-cp-cmd-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ workflow: { stateTracking } }),
  );
  const stdout: string[] = [];
  const stderr: string[] = [];
  const requests: { requester: string; reason: string }[] = [];
  return {
    stdout,
    stderr,
    requests,
    run: (args: string[]) =>
      main(args, {
        repoRoot: root,
        env: {},
        runner: async () => assert.fail("no command runs"),
        output: {
          stdout: (s: string) => stdout.push(s),
          stderr: (s: string) => stderr.push(s),
        },
        client: {
          forceReleaseTriageLock: async (input) => {
            requests.push(input);
            return answer();
          },
        },
      }),
  };
}

const release = (reason: string) => ["triage", "release", "--reason", reason];

test("a forced release sends the operator name and the reason", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(release("runner crashed")), 0);
  assert.deepEqual(f.requests, [
    { requester: operatorName(), reason: "runner crashed" },
  ]);
  assert.deepEqual(f.stdout, [
    "Released the triage lock held by runner-2. Triage is due.",
  ]);
  assert.deepEqual(f.stderr, []);
});

test("a free lock prints that no one holds it and exits 0", async (t) => {
  const f = await harness(t, "control-plane", async () => ({ result: "free" }));
  assert.equal(await f.run(release("check")), 0);
  assert.deepEqual(f.stdout, ["No one holds the triage lock."]);
});

test("a missing or blank reason is an error before any request", async (t) => {
  const f = await harness(t);
  for (const args of [
    ["triage", "release"],
    ["triage", "release", "--reason"],
    release("   "),
    ["triage", "release", "--reason", "a", "b"],
  ]) {
    f.stderr.length = 0;
    assert.equal(await f.run(args), 1, JSON.stringify(args));
    assert.ok(f.stderr.length > 0);
  }
  assert.deepEqual(f.requests, []);
});

test("another subcommand prints the usage and exits 1", async (t) => {
  const f = await harness(t);
  for (const args of [[], ["list"], ["triage", "take"]]) {
    f.stderr.length = 0;
    assert.equal(await f.run(args), 1);
    assert.deepEqual(f.stderr, [USAGE]);
  }
  assert.deepEqual(f.requests, []);
});

for (const mode of ["labels", "local"] as const) {
  test(`${mode} mode refuses control-plane commands`, async (t) => {
    const f = await harness(t, mode);
    assert.equal(await f.run(release("x")), 1);
    assert.deepEqual(f.stderr, [
      'patchmill control-plane requires workflow.stateTracking "control-plane".',
    ]);
    assert.deepEqual(f.requests, []);
  });
}

test("a client error exits 1 with its message", async (t) => {
  const f = await harness(t, "control-plane", async () => {
    throw new ControlPlaneError("unauthorized", "Control plane: Unauthorized.");
  });
  assert.equal(await f.run(release("x")), 1);
  assert.deepEqual(f.stderr, ["Control plane: Unauthorized."]);
});

test("--help prints the usage", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(["--help"]), 0);
  assert.match(f.stdout.join("\n"), new RegExp(USAGE.replace(/[<>]/g, ".")));
});
