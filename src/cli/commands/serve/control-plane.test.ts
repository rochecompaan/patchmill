import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { rm } from "node:fs/promises";
import { createGitFixture } from "../../../../test-support/git-fixture.ts";
import {
  FakeHost,
  writeFakeHostState,
} from "../../../../test-support/fake-host.ts";
import { parseConfig } from "../../../config/config.ts";
import type { PollClock } from "../../../control-plane/issue-download.ts";
import { ControlPlaneStore } from "../../../control-plane/store.ts";
import type { Issue } from "../../../host/types.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import type { ServeFlags } from "./args.ts";
import { startControlPlane } from "./control-plane.ts";

const KEY = "github-gh:github.com/fixture/repo";

function issue(number: number): Issue {
  return {
    number,
    title: `Issue ${number}`,
    body: "",
    labels: [],
    state: "open",
    url: `https://github.com/fixture/repo/issues/${number}`,
    author: "alice",
    createdAt: "2026-12-01T00:00:00Z",
    comments: [],
  };
}

async function setup(t: TestContext) {
  const git = await createGitFixture();
  t.after(() => rm(git.dir, { recursive: true, force: true }));
  const hostFile = join(git.dir, "host.json");
  writeFakeHostState(hostFile, { issues: [issue(1), issue(2)] });
  const host = Object.assign(new FakeHost(hostFile), {
    getRepository: async () => ({
      publicUrl: "https://github.com/fixture/repo",
      gitRemoteUrl: "git@github.com:fixture/repo.git",
    }),
  });
  const runner: CommandRunner = (command, args, options) =>
    command === "git" && args.join(" ") === "remote get-url origin"
      ? Promise.resolve({
          code: 0,
          stdout: "git@github.com:fixture/repo.git\n",
          stderr: "",
        })
      : runCommand(command, args, { ...options, env: git.env });
  const stdout: string[] = [];
  const stderr: string[] = [];
  const timers: { ms: number; cancelled: boolean }[] = [];
  const clock: PollClock = {
    after(ms) {
      const timer = { ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  const flags = (extra: Partial<ServeFlags> = {}): ServeFlags => ({
    host: "127.0.0.1",
    port: 0,
    sample: false,
    apiHost: "127.0.0.1",
    apiPort: 0,
    db: join(git.dir, "state", "cp.db"),
    ...extra,
  });
  const start = (
    extra: Partial<ServeFlags> = {},
    env: NodeJS.ProcessEnv = { PATCHMILL_CONTROL_PLANE_TOKEN: "secret-token" },
  ) =>
    startControlPlane({
      config: parseConfig({ workflow: { stateTracking: "control-plane" } }),
      repoRoot: git.repoRoot,
      runner,
      env,
      flags: flags(extra),
      output: {
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
      host,
      clock,
    });
  return { git, start, stdout, stderr, timers, dbPath: flags().db! };
}

const waitFor = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("condition not reached");
};

test("startControlPlane serves health, polls, and shows the board", async (t) => {
  const { start, stderr, timers, dbPath } = await setup(t);
  const running = await start();
  let closed = false;
  t.after(async () => {
    if (!closed) await running.close();
  });
  assert.equal(running.apiExposed, false);
  const health = await fetch(`${running.apiUrl}/health`);
  assert.deepEqual(await health.json(), { ok: true });
  const issues = await fetch(
    `${running.apiUrl}/v1/issues?repository=${encodeURIComponent(KEY)}`,
    { headers: { authorization: "Bearer secret-token" } },
  );
  assert.equal(issues.status, 200);
  await waitFor(() => timers.length === 1);
  const snapshot = await running.source.snapshot();
  assert.equal(snapshot.sessions, false);
  assert.deepEqual(
    snapshot.issues.map((i) => i.number),
    [1, 2],
  );
  const lines = stderr.map(
    (line) => JSON.parse(line) as Record<string, unknown>,
  );
  const startLine = lines.find((line) => line.op === "start");
  assert.equal(startLine?.schemaVersion, 3);
  assert.equal(startLine?.maxAssignmentsPerRunner, 3);
  assert.equal(startLine?.database, dbPath);
  assert.equal(startLine?.repository, KEY);
  assert.equal(startLine?.api, running.apiUrl);
  assert.equal(stderr.join("\n").includes("secret-token"), false);
  assert.ok(lines.some((line) => line.op === "poll" && line.result === "ok"));
  await running.close();
  closed = true;
  assert.equal(timers[0]!.cancelled, true);
  await assert.rejects(fetch(`${running.apiUrl}/health`));
  const store = ControlPlaneStore.open({
    path: dbPath,
    repository: KEY,
    now: () => new Date(),
  });
  assert.equal(store.triageDue(), true);
  assert.equal(store.issues({ state: "all" }).length, 2);
  store.close();
});

test("startControlPlane passes the runner capacity to the store", async (t) => {
  const { start } = await setup(t);
  const running = await start({ maxAssignmentsPerRunner: 1 });
  t.after(() => running.close());
  const post = async (path: string, body: Record<string, unknown>) => {
    const response = await fetch(`${running.apiUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: "Bearer secret-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ repository: KEY, ...body }),
    });
    assert.equal(response.status, 200, path);
    return (await response.json()) as Record<string, unknown>;
  };
  for (const n of [1, 2]) {
    await post(`/v1/issues/${n}/sync`, {});
    await post(`/v1/status/${n}`, {
      ifRevision: "0",
      writeId: `w${n}`,
      change: { status: "ready" },
    });
  }
  const next = () =>
    post("/v1/assignments/next", { runner: "r", mode: "unattended" });
  assert.equal((await next()).result, "assigned");
  assert.equal((await next()).result, "at-capacity");
});

test("a database for another repository refuses to start", async (t) => {
  const { start, dbPath } = await setup(t);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(dbPath, ".."), { recursive: true });
  ControlPlaneStore.open({
    path: dbPath,
    repository: "github-gh:github.com/other/repo",
    now: () => new Date(),
  }).close();
  await assert.rejects(start(), /belongs to github-gh:github.com\/other\/repo/);
});

test("a busy API port refuses to start and closes the store", async (t) => {
  const { start, dbPath } = await setup(t);
  const busy = createServer();
  await new Promise<void>((r) => busy.listen(0, "127.0.0.1", r));
  t.after(() => busy.close());
  const port = (busy.address() as { port: number }).port;
  await assert.rejects(start({ apiPort: port }), /EADDRINUSE/);
  // The store was closed, so another open succeeds at once.
  ControlPlaneStore.open({
    path: dbPath,
    repository: KEY,
    now: () => new Date(),
  }).close();
});

test("a non-loopback API host prints the network warning", async (t) => {
  const { start, stderr } = await setup(t);
  const running = await start({ apiHost: "0.0.0.0" });
  t.after(() => running.close());
  assert.equal(running.apiExposed, true);
  assert.ok(
    stderr.includes(
      "Warning: the control-plane API is available on the network. HTTP does not encrypt content. Use only a trusted network or VPN.",
    ),
  );
});

test("without the env token, serve creates the token file under HOME", async (t) => {
  const { start, git } = await setup(t);
  const home = join(git.dir, "home");
  const running = await start({}, { HOME: home });
  t.after(() => running.close());
  const file = join(
    home,
    ".local",
    "state",
    "patchmill",
    "control-plane.token",
  );
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});
