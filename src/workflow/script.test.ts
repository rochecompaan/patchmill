import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../process/command.ts";
import { readSets, resolveCwd, runScript } from "./script.ts";

const run = (
  text: string,
  over: Partial<Parameters<typeof runScript>[0]> = {},
) =>
  runScript({
    runner: runCommand,
    text,
    cwd: tmpdir(),
    env: {},
    timeoutMinutes: 0,
    ...over,
  });

test("the exit code, stdout, and stderr come back", async () => {
  assert.deepEqual(await run("echo out; echo err >&2; exit 7"), {
    kind: "exited",
    code: 7,
    stdout: "out\n",
    stderr: "err\n",
  });
  const dashed = await run("-no-such-command");
  assert.ok(dashed.kind === "exited" && dashed.code === 127);
});

test("a script gets its variables and an empty stdin", async (t) => {
  process.env.PATCHMILL_ISSUE = "99";
  process.env.PATCHMILL_OTHER = "kept";
  t.after(() => {
    delete process.env.PATCHMILL_ISSUE;
    delete process.env.PATCHMILL_OTHER;
  });
  const result = await run(
    'cat; echo "$PATCHMILL_BASE|${PATCHMILL_ISSUE-unset}|$PATCHMILL_OTHER"',
    { env: { PATCHMILL_BASE: "main" } },
  );
  // A fixed variable of an outer run never reaches the script.
  assert.ok(result.kind === "exited");
  assert.equal(result.stdout, "main|unset|kept\n");
});

test("a limit stops the script and its background child", async () => {
  const result = await run("sleep 600 & echo $!; wait", {
    timeoutMinutes: 0.005,
  });
  assert.ok(result.kind === "timed-out", result.kind);
  assert.equal(result.minutes, 0.005);
  const pid = Number(result.stdout);
  assert.ok(pid > 0);
  // A zombie still has a process entry, so read its state.
  const state = await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  assert.ok(state === "" || / Z /.test(state), state);
});

test("a limit counts when only a background child still runs", async () => {
  const result = await run("sleep 600 &", { timeoutMinutes: 0.005 });
  assert.equal(result.kind, "timed-out");
});

test("an abort stops the script", async () => {
  const stop = new AbortController();
  const result = run("sleep 600", { signal: stop.signal });
  stop.abort();
  assert.deepEqual(await result, { kind: "aborted" });
});

test("readSets takes the last line of each name", () => {
  assert.deepEqual(readSets(["A", "B"], "A=1\r\nX=9\nA=a=b c\n"), {
    values: { A: "a=b c" },
    missing: ["B"],
  });
  assert.deepEqual(readSets(["A"], "A= 1 \r\n").values, { A: " 1 " });
});

test("resolveCwd fills in one variable", async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-cwd-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(join(root, "wt/web"), { recursive: true });
  const env = { PATCHMILL_WORKTREE: join(root, "wt"), PATCHMILL_EMPTY: "" };
  assert.equal(await resolveCwd(undefined, root, env), root);
  assert.equal(await resolveCwd("wt", root, env), join(root, "wt"));
  assert.equal(
    await resolveCwd("$PATCHMILL_WORKTREE/web", root, env),
    join(root, "wt/web"),
  );
  await assert.rejects(
    resolveCwd("$PATCHMILL_NONE/web", root, env),
    /PATCHMILL_NONE has no value/,
  );
  await assert.rejects(
    resolveCwd("$PATCHMILL_EMPTY/web", root, env),
    /PATCHMILL_EMPTY has no value/,
  );
  await assert.rejects(
    resolveCwd("$PATCHMILL_WORKTREE/none", root, env),
    /wt\/none is not a folder/,
  );
});
