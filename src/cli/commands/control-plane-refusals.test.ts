import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../config/config.ts";
import type { CommandRunner } from "../../process/command.ts";
import { main as labels } from "./labels/main.ts";
import { main as release } from "./release/main.ts";
import { main as runOnce } from "./run-once/main.ts";
import { main as triage } from "./triage/main.ts";

async function controlPlaneRepo(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-cp-refuse-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ workflow: { stateTracking: "control-plane" } }),
  );
  const calls: string[] = [];
  const runner: CommandRunner = async (command, args) => {
    calls.push([command, ...args].join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    root,
    calls,
    stderr,
    options: {
      repoRoot: root,
      runner,
      output: {
        stdout: (s: string) => stdout.push(s),
        stderr: (s: string) => stderr.push(s),
      },
    },
  };
}

const cases: {
  name: string;
  run: (
    options: Awaited<ReturnType<typeof controlPlaneRepo>>["options"],
  ) => Promise<number>;
  reason: string;
}[] = [
  {
    name: "release",
    run: (options) => release(["--issue", "4"], options),
    reason:
      "patchmill release does not work in control-plane mode. Use patchmill control-plane abandon (#360).",
  },
  {
    name: "plain run-once",
    run: (options) => runOnce([], options),
    reason:
      "patchmill run-once without --interactive does not work in control-plane mode. Use patchmill run (#360).",
  },
  {
    name: "run-once --issue",
    run: (options) => runOnce(["--issue", "4"], options),
    reason:
      "patchmill run-once without --interactive does not work in control-plane mode. Use patchmill run (#360).",
  },
  {
    name: "run-once --interactive",
    run: (options) => runOnce(["--interactive"], options),
    reason:
      "patchmill run-once --interactive does not support control-plane mode yet (#362).",
  },
  {
    name: "triage",
    run: (options) => triage([], options),
    reason: "patchmill triage does not support control-plane mode yet (#359).",
  },
  {
    name: "labels setup",
    run: (options) => labels(["setup"], options),
    reason: "Control-plane mode does not use labels.",
  },
];

for (const { name, run, reason } of cases)
  test(`${name} refuses in control-plane mode before any host call or lock`, async (t) => {
    const repo = await controlPlaneRepo(t);
    assert.equal(await run(repo.options), 1);
    assert.ok(repo.stderr.join("\n").includes(reason), repo.stderr.join("\n"));
    assert.deepEqual(
      repo.calls.filter((call) => /^(gh|tea) /.test(call)),
      [],
    );
    assert.deepEqual(await readdir(repo.root), [CONFIG_FILE]);
  });
