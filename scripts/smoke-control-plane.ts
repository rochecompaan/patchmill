// Smoke test of control-plane assignments and the runner loop, in one process.
// It drives Work source passes directly, without the Runner shell's sleeps.
// The steps keep the numbers of the parent spec's smoke test; steps 9 and 12
// belong to later slices.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../src/config/config.ts";
import { startControlPlaneApi } from "../src/control-plane/api-server.ts";
import {
  createControlPlaneClient,
  type ControlPlaneClient,
} from "../src/control-plane/client.ts";
import { createIssueDownload } from "../src/control-plane/issue-download.ts";
import { ControlPlaneStore } from "../src/control-plane/store.ts";
import { holdTriageLock } from "../src/control-plane/triage-lock-holder.ts";
import type { Issue } from "../src/host/types.ts";
import { ControlPlaneWorkflowState } from "../src/kernel/control-plane-workflow.ts";
import { createKernelGit } from "../src/kernel/git.ts";
import { artifactFileName, branchName } from "../src/kernel/names.ts";
import { runOneIssue, type RunOnceDeps } from "../src/kernel/run-once.ts";
import { controlPlaneWorkSource } from "../src/kernel/runner/control-plane-work-source.ts";
import type { WorkSource } from "../src/kernel/runner/shell.ts";
import { runTriage } from "../src/kernel/triage.ts";
import {
  CommandFailedError,
  runCommand,
  type CommandRunner,
} from "../src/process/command.ts";
import { FakeHost, writeFakeHostState } from "../test-support/fake-host.ts";
import { createGitFixture } from "../test-support/git-fixture.ts";

const KEY = "github-gh:github.com/fixture/repo";
const TOKEN = "smoke-token";
const TITLES = [
  "Add login",
  "Add logout",
  "Add search",
  "Add export",
  "Add import",
  "Add audit",
];
const CREATED = "2026-12-01";

const fixture = await createGitFixture();
const lines: string[] = [];
const log = (line: string) => lines.push(line);
let api: Awaited<ReturnType<typeof startControlPlaneApi>> | undefined;
let store: ControlPlaneStore | undefined;
try {
  await smoke();
  console.log("smoke:control-plane ok");
} catch (error) {
  console.error(lines.join("\n"));
  throw error;
} finally {
  await api?.close();
  store?.close();
  await fs.rm(fixture.dir, { recursive: true, force: true });
}

async function smoke(): Promise<void> {
  const { dir, env } = fixture;
  const runner: CommandRunner = (command, args, options) =>
    runCommand(command, args, { ...options, env });
  const git = async (args: string[], cwd: string) => {
    const result = await runner("git", args, { cwd });
    if (result.code !== 0) throw new CommandFailedError("git", args, result);
    return result.stdout.trim();
  };
  const issue = (n: number): Issue => ({
    number: n,
    title: TITLES[n - 1]!,
    body: TITLES[n - 1]!,
    labels: [],
    state: "open",
    url: `https://example.invalid/${n}`,
    author: "owner",
    createdAt: `${CREATED}T00:00:0${n}Z`,
    comments: [],
  });
  const hostFile = join(dir, "host.json");
  writeFakeHostState(hostFile, { issues: TITLES.map((_, i) => issue(i + 1)) });
  const host = new FakeHost(hostFile);
  const mutate = async (fn: (state: ReturnType<FakeHost["state"]>) => void) => {
    const state = host.state();
    fn(state);
    await fs.writeFile(hostFile, JSON.stringify(state));
  };

  // Spec and plan on each issue branch, except issue 3, which never runs.
  const seed = join(dir, "seed");
  await git(["fetch", "-q", "origin"], seed);
  for (const n of [1, 2, 4, 5, 6]) {
    await git(["checkout", "-q", "-B", `seed-${n}`, "origin/main"], seed);
    const title = TITLES[n - 1]!;
    for (const [folder, kind] of [
      ["docs/specs", "spec"],
      ["docs/plans", "plan"],
    ] as const) {
      await fs.mkdir(join(seed, folder), { recursive: true });
      await fs.writeFile(
        join(
          seed,
          folder,
          artifactFileName(kind, new Date(2026, 11, 1), n, title),
        ),
        `${kind} for #${n}\n`,
      );
    }
    await git(["add", "."], seed);
    await git(["commit", "-qm", `Artifacts for #${n}`], seed);
    await git(["push", "-q", "origin", `HEAD:${branchName(n, title)}`], seed);
  }

  // The control plane: store, download, and API.
  const dbPath = join(dir, "cp.db");
  const now = () => new Date();
  const open = () =>
    ControlPlaneStore.open({
      path: dbPath,
      repository: KEY,
      now,
      maxAssignmentsPerRunner: 2,
    });
  store = open();
  let download = createIssueDownload({ host, store, now, log: () => {} });
  const start = async (port = 0) =>
    startControlPlaneApi({
      host: "127.0.0.1",
      port,
      token: TOKEN,
      store: store!,
      download,
      log: () => {},
    });
  api = await start();
  const port = Number(new URL(api.url).port);
  const client: ControlPlaneClient = createControlPlaneClient({
    url: api.url,
    token: TOKEN,
    repository: KEY,
  });
  await download.poll();
  for (let n = 1; n <= TITLES.length; n++) {
    const current = await client.issue(n);
    await client.setStatus(n, {
      ifRevision: current.revision,
      writeId: `seed-${n}`,
      change: { status: "ready" },
    });
  }
  // Each poll reads the dependency links of open ready issues.
  await download.poll();

  // The runners' clock. Moving it forward makes every re-check time due.
  let skew = 0;
  const runnerNow = () => new Date(Date.now() + skew);
  const skipWaits = () => {
    skew += 3_600_000;
  };

  // Two runners on two clones of one remote.
  const cloneB = join(dir, "repo-b");
  await git(["clone", "-q", fixture.originPath, cloneB], dir);
  const config = structuredClone(DEFAULT_CONFIG);
  config.pi.timeoutMinutes = 0.5;
  type Runner = {
    name: string;
    root: string;
    steps: unknown[];
    script: string;
    deps: RunOnceDeps;
    source: WorkSource;
    make(): WorkSource;
    pass(): ReturnType<WorkSource["pass"]>;
    step(step: unknown): Promise<void>;
  };
  const makeRunner = async (name: string, root: string): Promise<Runner> => {
    const script = join(dir, `${name}-steps.json`);
    await fs.writeFile(script, "[]");
    const wrapper = join(dir, `${name}-pi.mjs`);
    await fs.writeFile(
      wrapper,
      `Object.assign(process.env, ${JSON.stringify({ ...fixture.gitEnv, PATCHMILL_FAKE_PI_SCRIPT: script, PATCHMILL_FAKE_HOST_STATE: hostFile })}); await import(${JSON.stringify(new URL("../test-support/fake-pi.mjs", import.meta.url).href)});`,
    );
    const deps: RunOnceDeps = {
      host,
      workflow: new ControlPlaneWorkflowState({
        client,
        host,
        outages: { kind: "fail" },
      }),
      runner,
      git: createKernelGit(runner, root),
      piCommand: { command: process.execPath, argsPrefix: [wrapper] },
      extensionPaths: [],
      repoRoot: root,
      now: runnerNow,
      output: {
        stdout: (s) => log(`[${name}] ${s}`),
        stderr: (s) => log(`[${name}] ${s}`),
      },
    };
    const make = () =>
      controlPlaneWorkSource({
        config,
        deps,
        runOneIssue,
        client,
        runnerName: name,
        backoff: { initialSeconds: 60, maxSeconds: 900 },
        random: () => 0.5,
        sleep: (ms) =>
          new Promise((resolve) => setTimeout(resolve, Math.min(ms, 50))),
        retro: async () => {},
      });
    const steps: unknown[] = [];
    const r: Runner = {
      name,
      root,
      steps,
      script,
      deps,
      source: make(),
      make,
      pass: () => r.source.pass(new AbortController().signal),
      async step(step) {
        steps.push(step);
        await fs.writeFile(script, JSON.stringify(steps));
      },
    };
    return r;
  };
  const a = await makeRunner("smoke-a", fixture.repoRoot);
  const b = await makeRunner("smoke-b", cloneB);
  const active = async (r?: Runner) =>
    (await client.assignments(r ? { runner: r.name } : {}))
      .map((row) => row.issue)
      .sort();
  const needsInfo = {
    result: { status: "needsInfo", summary: "Which provider should it use?" },
  };
  // A needsInfo stop after pushed work, so a later run can resume from it.
  const progress = (runner: string) => ({
    writeFiles: { [`progress-${runner}.txt`]: `${runner} started\n` },
    commit: `Progress by ${runner}`,
    push: true,
    ...needsInfo,
  });
  const remoteHead = async (n: number) =>
    (
      await git(
        ["ls-remote", "origin", `refs/heads/${branchName(n, TITLES[n - 1]!)}`],
        seed,
      )
    ).split("\t")[0]!;
  const implement = (n: number) => ({
    writeFiles: { [`issue-${n}.ts`]: `export const issue = ${n};\n` },
    commit: `Implement #${n}`,
    push: true,
    pullRequest: { draft: false, body: `Closes #${n}` },
    result: { status: "done", summary: `Issue #${n} done` },
  });
  const merge = async (n: number) => {
    const head = branchName(n, TITLES[n - 1]!);
    await git(["checkout", "-q", "-B", "main", "origin/main"], seed);
    await git(["fetch", "-q", "origin", head], seed);
    await git(["merge", "-q", "--no-edit", "FETCH_HEAD"], seed);
    await git(["push", "-q", "origin", "HEAD:main"], seed);
    await git(["fetch", "-q", "origin"], seed);
    await mutate((state) => {
      state.pullRequests.find((pr) => pr.headBranch === head)!.state = "merged";
      state.issues.find((i) => i.number === n)!.state = "closed";
    });
  };

  // Step 1: both runners pass at once and get two different issues.
  await a.step(progress(a.name));
  await b.step(progress(b.name));
  const first = await Promise.all([a.pass(), b.pass()]);
  assert.deepEqual(first, [{ kind: "worked" }, { kind: "worked" }], "step 1");
  const [a1] = await active(a);
  const [b1] = await active(b);
  assert.ok(a1 !== undefined && b1 !== undefined, "step 1: one each");
  assert.deepEqual([a1, b1].sort(), [1, 2], "step 1: different issues");
  assert.equal((await client.issue(a1)).status, "needsInfo", "step 1");
  const pushedByB = await remoteHead(b1);

  // Step 3: issue 3 closes after the last poll. The runner that gets it hands
  // it back, and selection does not assign it again.
  await mutate((state) => {
    state.issues.find((i) => i.number === 3)!.state = "closed";
  });
  assert.deepEqual(
    await a.pass(),
    { kind: "idle", reason: "handed back issue #3" },
    "step 3",
  );
  assert.equal((await client.issue(3)).state, "closed", "step 3: refreshed");
  assert.deepEqual(await active(a), [a1], "step 3: handed back");

  // Step 2: smoke-a reaches 2 assignments and gets at-capacity.
  await a.step(implement(4));
  assert.deepEqual(await a.pass(), { kind: "worked" }, "step 2: runs #4");
  assert.deepEqual(await active(a), [a1, 4].sort(), "step 2: never #3");
  assert.equal((await client.issue(4)).status, "done", "step 2");
  assert.deepEqual(
    await a.pass(),
    { kind: "idle", reason: "at capacity" },
    "step 2",
  );

  // Step 4: smoke-a restarts after a crash that left #a1 In Progress. A new
  // Work source finds its assignments and resumes #a1.
  const crashed = await client.issue(a1);
  await client.setStatus(a1, {
    ifRevision: crashed.revision,
    writeId: `crash-${a1}`,
    runner: a.name,
    change: { status: "inProgress" },
  });
  const before = (await client.assignments({ runner: a.name })).map(
    (row) => row.id,
  );
  a.source = a.make();
  await a.step(needsInfo);
  assert.deepEqual(await a.pass(), { kind: "worked" }, "step 4: resumed");
  assert.equal(
    await fs.readFile(`${a.script}.counter`, "utf8"),
    String(a.steps.length),
    "step 4: the resumed Run attempt ran",
  );
  assert.equal((await client.issue(a1)).status, "needsInfo", "step 4");
  assert.deepEqual(
    (await client.assignments({ runner: a.name })).map((row) => row.id),
    before,
    "step 4: same assignments",
  );

  // Step 5: the control plane restarts on the same file and keeps everything.
  const snapshot = async () => ({
    assignments: await client.assignments({}),
    history: await Promise.all(
      TITLES.map((_, i) => client.statusHistory(i + 1)),
    ),
  });
  const saved = await snapshot();
  await api.close();
  store.close();
  store = open();
  download = createIssueDownload({ host, store, now, log: () => {} });
  api = await start(port);
  // A kept-alive socket of the old server can fail the first call. A runner
  // treats that as a failed pass and tries again.
  await client.health().catch(() => {});
  assert.deepEqual(await snapshot(), saved, "step 5");

  // Step 6: a trusted reply and triage make a1 ready. smoke-a resumes it
  // before it asks for a new issue.
  await mutate((state) => {
    state.issues
      .find((i) => i.number === a1)!
      .comments.push({
        author: "owner",
        body: "Use the built-in provider.",
        createdAt: new Date().toISOString(),
        url: `https://example.invalid/${a1}#reply`,
      });
  });
  await download.poll();
  const triageScript = join(dir, "triage-steps.json");
  await fs.writeFile(
    triageScript,
    JSON.stringify([
      {
        stdout: `\`\`\`json\n${JSON.stringify({ label: "agent-ready", comment: "Clear now.", blockedBy: [] })}\n\`\`\``,
      },
    ]),
  );
  const triageWrapper = join(dir, "triage-pi.mjs");
  await fs.writeFile(
    triageWrapper,
    `Object.assign(process.env, ${JSON.stringify({ ...fixture.gitEnv, PATCHMILL_FAKE_PI_SCRIPT: triageScript, PATCHMILL_FAKE_HOST_STATE: hostFile })}); await import(${JSON.stringify(new URL("../test-support/fake-pi.mjs", import.meta.url).href)});`,
  );
  const taken = await holdTriageLock({
    client,
    holder: "smoke",
    requireDue: false,
  });
  assert.equal(taken.kind, "held", "step 6: triage lock");
  if (taken.kind !== "held") return;
  try {
    const outcomes = await runTriage(
      config,
      {
        ...a.deps,
        workflow: new ControlPlaneWorkflowState({
          client,
          host,
          outages: { kind: "fail" },
        }),
        piCommand: { command: process.execPath, argsPrefix: [triageWrapper] },
      },
      { issue: a1, beforeWrite: taken.lock.beforeWrite },
    );
    assert.deepEqual(
      outcomes,
      [{ issue: a1, status: "ready", applied: true }],
      "step 6: triage",
    );
  } finally {
    await taken.lock.release(false);
  }
  await a.step(implement(a1));
  const calls = { next: 0 };
  const next = client.nextAssignment.bind(client);
  client.nextAssignment = async (...args) => {
    calls.next++;
    return next(...args);
  };
  assert.deepEqual(await a.pass(), { kind: "worked" }, "step 6: resumes");
  assert.equal(calls.next, 0, "step 6: own work first");
  assert.equal((await client.issue(a1)).status, "done", "step 6");

  // Step 7: the merge of #4 completes its assignment, and smoke-a gets #5.
  await merge(4);
  await download.poll();
  skipWaits();
  await a.step(implement(5));
  assert.deepEqual(await a.pass(), { kind: "worked" }, "step 7");
  assert.deepEqual(await active(a), [a1, 5].sort(), "step 7: completed #4");
  assert.equal((await client.issue(5)).status, "done", "step 7");

  // Step 8: an operator abandons b1. After #a1 merges, smoke-a gets b1 and
  // resumes from its pushed branch.
  const [bAssignment] = await client.assignments({ runner: b.name });
  await client.abandonAssignment(bAssignment!.id, {
    requester: "operator",
    reason: "Move it",
  });
  assert.equal((await client.issue(b1)).status, "ready", "step 8: ready again");
  await merge(a1);
  await download.poll();
  skipWaits();
  await a.step(implement(b1));
  assert.deepEqual(await a.pass(), { kind: "worked" }, "step 8");
  assert.deepEqual(await active(a), [5, b1].sort(), "step 8: took b1");
  assert.equal((await client.issue(b1)).status, "done", "step 8");
  assert.deepEqual(await active(b), [], "step 8: smoke-b has none");
  await git(["fetch", "-q", "origin"], seed);
  const resumed = await runner(
    "git",
    ["merge-base", "--is-ancestor", pushedByB, await remoteHead(b1)],
    { cwd: seed },
  );
  assert.equal(resumed.code, 0, "step 8: resumed from smoke-b's pushed work");

  // Step 10: a paused assignment does not start; after resume it runs.
  const assigned = await client.nextAssignment({
    runner: b.name,
    mode: "unattended",
  });
  assert.equal(assigned.result, "assigned", "step 10");
  if (assigned.result !== "assigned") return;
  assert.equal(assigned.issue.number, 6, "step 10");
  await client.pauseAssignment(assigned.assignment.id, {
    requester: "operator",
  });
  await b.step(implement(6));
  assert.deepEqual(
    await b.pass(),
    { kind: "idle", reason: "no eligible issue" },
    "step 10: paused",
  );
  assert.equal(b.steps.length, 2, "step 10");
  await client.resumeAssignment(assigned.assignment.id, {
    requester: "operator",
  });
  // The paused pass set a re-check time (spec decision 16).
  skipWaits();
  assert.deepEqual(await b.pass(), { kind: "worked" }, "step 10: resumed");
  assert.equal((await client.issue(6)).status, "done", "step 10");

  // Step 11: neither clone has local state.
  for (const root of [a.root, b.root])
    await assert.rejects(
      fs.stat(join(root, ".patchmill/state")),
      { code: "ENOENT" },
      "step 11",
    );
}
