import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  FakeHost,
  writeFakeHostState,
} from "../../../../test-support/fake-host.ts";
import { DEFAULT_CONFIG } from "../../../config/config.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import { consoleSkillPaths } from "../../../console/skills.ts";
import {
  provisionReviewerAgent,
  provisionWorkerAgent,
} from "../init/agent-dir.ts";
import {
  ControlPlaneError,
  type connectControlPlane,
} from "../../../control-plane/client.ts";
import { runDoctorChecks } from "./checks.ts";
import { main } from "./main.ts";

async function fixture(t: TestContext) {
  const repoRoot = await mkdtemp(join(tmpdir(), "patchmill-doctor-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  assert.equal(
    (await runCommand("git", ["init", "-q"], { cwd: repoRoot })).code,
    0,
  );
  const home = await mkdtemp(join(tmpdir(), "patchmill-doctor-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const earlierHome = process.env.HOME;
  t.after(() => {
    process.env.HOME = earlierHome;
  });
  process.env.HOME = home;
  const config = structuredClone(DEFAULT_CONFIG);
  config.paths.runsDir = "custom/runs";
  config.pi.agentDir = "custom/agent";
  for (const path of Object.values(config.skills)) {
    if (path === null) continue;
    await mkdir(join(repoRoot, path), { recursive: true });
    await writeFile(join(repoRoot, path, "SKILL.md"), "fixture");
  }
  await provisionReviewerAgent(repoRoot, config.pi.agentDir, null);
  await provisionWorkerAgent({
    repoRoot,
    agentDir: config.pi.agentDir,
    timeoutMinutes: null,
    skillPaths: [],
  });
  const state = join(repoRoot, "host.json");
  writeFakeHostState(state, { labels: Object.values(config.labels) });
  const host = new FakeHost(state);
  const probes: string[] = [];
  const runner: CommandRunner = async (command, args, options) => {
    assert.equal(command, "git");
    if (args[0] === "--version")
      return { code: 0, stdout: "git version 2.56.0\n", stderr: "" };
    assert.deepEqual(args.slice(0, 2), ["check-ignore", "-q"]);
    assert.equal(options?.cwd, repoRoot);
    probes.push(args.at(-1)!);
    return { code: 0, stdout: "", stderr: "" };
  };
  const script = join(repoRoot, "fake-pi.cjs");
  await writeFile(
    script,
    `const fs = require('node:fs');
const args = process.argv.slice(2);
const prompt = args.find(a => a.startsWith('@')).slice(1);
if (!args.includes('-p') || args.includes('--skill') || fs.readFileSync(prompt, 'utf8') !== 'Reply with exactly OK' || process.env.PI_CODING_AGENT_DIR !== ${JSON.stringify(join(repoRoot, config.pi.agentDir))}) process.exit(8);
console.log('OK');`,
  );
  return {
    repoRoot,
    config,
    host,
    runner,
    probes,
    script,
    deps: {
      repoRoot,
      config,
      host,
      runner,
      piCommand: { command: process.execPath, argsPrefix: [script] },
      packageRoot: process.cwd(),
    },
  };
}

test("checks are ordered, read-only, and smoke uses configured paths and supervisor prefix", async (t) => {
  const f = await fixture(t);
  const checks = await runDoctorChecks(f.deps);
  assert.deepEqual(
    checks.map((c) => c.name),
    [
      "host CLI",
      "labels",
      "git",
      "excludes",
      "skills",
      "selection",
      "reviewer",
      "worker",
      "subagent config",
      "pi-subagents",
      "Pi smoke",
      "trusted authors",
    ],
  );
  assert.deepEqual(
    checks.map((c) => c.status),
    [...Array<string>(11).fill("pass"), "warn"],
  );
  assert.deepEqual(f.probes, [".worktrees", "custom/runs", "custom/agent"]);
  assert.deepEqual(f.host.state().calls, ["checkCli", "listLabels"]);
  const dirs = await readdir(join(f.repoRoot, "custom/runs"));
  assert.equal(dirs.length, 1);
  assert.match(
    await readFile(join(f.repoRoot, "custom/runs", dirs[0]!, "pi.log"), "utf8"),
    /OK/,
  );
});

test("doctor checks state instead of labels in local mode", async (t) => {
  const f = await fixture(t);
  f.config.workflow.stateTracking = "local";
  const statePath = join(f.repoRoot, ".patchmill/state");
  for (const syncedUpTo of [undefined, "2026-11-07T12:00:00Z"]) {
    if (syncedUpTo) {
      await mkdir(join(statePath, "issues"), { recursive: true });
      await writeFile(
        join(statePath, "issues/sync.json"),
        JSON.stringify({
          repository: "owner/repo",
          fullSyncAt: syncedUpTo,
          syncedUpTo,
        }),
      );
    }
    const checks = await runDoctorChecks(f.deps);
    assert.equal(
      checks.some((c) => c.name === "labels"),
      false,
    );
    assert.deepEqual(
      checks.find((c) => c.name === "state"),
      {
        name: "state",
        status: "pass",
        message: syncedUpTo
          ? `Synced up to ${syncedUpTo}`
          : "Writable, not synced yet",
      },
    );
    assert.equal(f.host.state().calls.includes("listLabels"), false);
    assert.ok(f.probes.includes(".patchmill/state/"));
    if (!syncedUpTo) {
      await assert.rejects(readdir(statePath), { code: "ENOENT" });
    }
  }
});

test("doctor rejects a regular file at the state directory path", async (t) => {
  const f = await fixture(t);
  f.config.workflow.stateTracking = "local";
  const statePath = join(f.repoRoot, ".patchmill/state");
  await writeFile(statePath, "not a directory");
  const checks = await runDoctorChecks(f.deps);
  const stateCheck = checks.find((c) => c.name === "state")!;
  assert.equal(stateCheck.status, "fail");
  assert.ok(stateCheck.message.includes(statePath));
  assert.equal(await readFile(statePath, "utf8"), "not a directory");
});

test("missing resources fail or warn without preventing later probes", async (t) => {
  const f = await fixture(t);
  writeFakeHostState(join(f.repoRoot, "host.json"), {
    labels: ["agent-ready"],
  });
  await rm(join(f.repoRoot, f.config.skills.planning, "SKILL.md"));
  await rm(join(f.repoRoot, f.config.pi.agentDir, "agents/reviewer.md"));
  const checks = await runDoctorChecks({
    ...f.deps,
    runner: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  assert.match(checks.find((c) => c.name === "labels")!.message, /in-progress/);
  assert.equal(checks.find((c) => c.name === "labels")!.status, "fail");
  assert.equal(checks.find((c) => c.name === "skills")!.status, "fail");
  assert.equal(checks.find((c) => c.name === "excludes")!.status, "warn");
  assert.equal(checks.find((c) => c.name === "reviewer")!.status, "fail");
  assert.equal(checks.find((c) => c.name === "Pi smoke")!.status, "pass");
});

test("doctor accepts an approval label in another letter case, not a status label", async (t) => {
  const f = await fixture(t);
  const labels = Object.values(f.config.labels).map((name) =>
    ["skip-spec-approval", "agent-ready"].includes(name)
      ? name.toUpperCase()
      : name,
  );
  writeFakeHostState(join(f.repoRoot, "host.json"), { labels });
  const checks = await runDoctorChecks(f.deps);
  assert.equal(
    checks.find((c) => c.name === "labels")!.message,
    "Missing labels: agent-ready",
  );
});

test("probe exceptions become diagnostics, smoke failures include the log path", async (t) => {
  const f = await fixture(t);
  f.host.checkCli = async () => {
    throw new Error("CLI unavailable");
  };
  f.host.listLabels = async () => {
    throw new Error("labels unavailable");
  };
  await writeFile(f.script, "console.log('not ready'); process.exit(2)");
  const checks = await runDoctorChecks({
    ...f.deps,
    runner: async () => {
      throw new Error("git unavailable");
    },
  });
  assert.equal(checks[0]!.status, "fail");
  assert.match(checks[0]!.message, /CLI unavailable/);
  assert.equal(checks[1]!.status, "fail");
  assert.equal(checks[2]!.status, "fail");
  assert.equal(checks[3]!.status, "warn");
  const smoke = checks.find((c) => c.name === "Pi smoke")!;
  assert.equal(smoke.status, "fail");
  assert.match(smoke.message, /custom\/runs\/doctor-.*\/pi.log/);
  await writeFile(f.script, "console.log('OK'); process.exit(2)");
  assert.equal(
    (await runDoctorChecks(f.deps)).find((c) => c.name === "Pi smoke")!.status,
    "fail",
  );
});

for (const [output, status, message] of [
  [
    "git version 2.37.1",
    "fail",
    "Git 2.38 or later is required; found 2.37.1. Upgrade Git.",
  ],
  ["git version 2.38.0", "pass", "Ready"],
  ["git version 2.56.0.windows.1", "pass", "Ready"],
  ["nonsense", "fail", "Cannot read the Git version: nonsense"],
] as const) {
  test(`git version check: ${output}`, async (t) => {
    const f = await fixture(t);
    const checks = await runDoctorChecks({
      ...f.deps,
      runner: async (command, args, options) =>
        args[0] === "--version"
          ? { code: 0, stdout: `${output}\n`, stderr: "" }
          : f.runner(command, args, options),
    });
    assert.deepEqual(
      checks.find((c) => c.name === "git"),
      { name: "git", status, message },
    );
  });
}

test("a passing host CLI check shows its message", async (t) => {
  const f = await fixture(t);
  f.host.checkCli = async () => ({ ok: true, message: "app token guidance" });
  let checks = await runDoctorChecks(f.deps);
  assert.equal(checks[0]!.status, "pass");
  assert.equal(checks[0]!.message, "app token guidance");
  f.host.checkCli = async () => ({ ok: true, message: "" });
  checks = await runDoctorChecks(f.deps);
  assert.equal(checks[0]!.status, "pass");
  assert.equal(checks[0]!.message, "Ready");
});

test("a host CLI failure remains a failure even without a diagnostic message", async (t) => {
  const f = await fixture(t);
  f.host.checkCli = async () => ({ ok: false, message: "" });
  const checks = await runDoctorChecks(f.deps);
  assert.equal(checks[0]!.status, "fail");
  assert.ok(checks[0]!.message.length > 0);
});

async function cli(t: TestContext) {
  const f = await fixture(t);
  await writeFile(
    join(f.repoRoot, "patchmill.config.json"),
    JSON.stringify(f.config),
  );
  const stdout: string[] = [],
    stderr: string[] = [];
  const options = {
    repoRoot: f.repoRoot,
    host: f.host,
    runner: f.runner,
    piCommand: f.deps.piCommand,
    output: {
      stdout: (s: string) => stdout.push(s),
      stderr: (s: string) => stderr.push(s),
    },
  };
  return { f, stdout, stderr, options };
}

test("a stale reviewer fails with a fix hint", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.repoRoot, f.config.pi.agentDir, "agents/reviewer.md"),
    "fixture",
  );
  const reviewer = (await runDoctorChecks(f.deps)).find(
    (c) => c.name === "reviewer",
  )!;
  assert.equal(reviewer.status, "fail");
  assert.match(reviewer.message, /--fix/);
});

test("the worker file is current with and without skill paths", async (t) => {
  const f = await fixture(t);
  const worker = async () =>
    (await runDoctorChecks(f.deps)).find((c) => c.name === "worker")!;
  assert.equal((await worker()).status, "pass");
  const skillPaths = consoleSkillPaths(f.config, f.repoRoot);
  assert.equal(
    await provisionWorkerAgent({
      repoRoot: f.repoRoot,
      agentDir: f.config.pi.agentDir,
      timeoutMinutes: null,
      skillPaths,
    }),
    "written",
  );
  assert.equal((await worker()).status, "pass");
});

test("a stale or missing worker file warns with a fix hint", async (t) => {
  const f = await fixture(t);
  const file = join(
    f.repoRoot,
    f.config.pi.agentDir,
    "agents/patchmill-implementation.md",
  );
  const worker = async () =>
    (await runDoctorChecks(f.deps)).find((c) => c.name === "worker")!;
  const content = await readFile(file, "utf8");
  await writeFile(
    file,
    content.replace(
      /^tools: .*$/m,
      "tools: read, grep, find, ls, bash, edit, write, subagent, bg_wait, subagent_supervisor",
    ),
  );
  const stale = await worker();
  assert.equal(stale.status, "warn");
  assert.match(
    stale.message,
    /Stale worker: .*patchmill-implementation\.md.*--fix/,
  );
  await rm(file);
  const missing = await worker();
  assert.equal(missing.status, "warn");
  assert.match(missing.message, /Missing worker/);
});

test("a removed pi-subagents config key fails and names the key", async (t) => {
  const f = await fixture(t);
  const directory = join(
    f.repoRoot,
    f.config.pi.agentDir,
    "extensions/subagent",
  );
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "config.json"), '{ "waitTool": true }');
  const config = (await runDoctorChecks(f.deps)).find(
    (c) => c.name === "subagent config",
  )!;
  assert.equal(config.status, "fail");
  assert.match(config.message, /waitTool/);
});

test("doctor --fix restores only the managed agents", async (t) => {
  const { f, stdout, options } = await cli(t);
  const agents = join(f.repoRoot, f.config.pi.agentDir, "agents");
  const reviewer = join(agents, "reviewer.md");
  const worker = join(agents, "patchmill-implementation.md");
  const settings = join(f.repoRoot, f.config.pi.agentDir, "settings.json");
  await rm(reviewer);
  await writeFile(worker, "worker bytes");
  await writeFile(settings, "{}\n");
  assert.equal(await main([], options), 1);
  assert.ok(stdout.some((s) => s.startsWith("[fail] reviewer:")));
  stdout.length = 0;
  assert.equal(await main(["--fix"], options), 0, stdout.join("\n"));
  assert.ok(stdout.includes(`[fixed] reviewer: wrote ${reviewer}`));
  assert.ok(stdout.some((s) => s.startsWith("[pass] reviewer:")));
  assert.ok(stdout.includes(`[fixed] worker: wrote ${worker}`));
  assert.ok(stdout.some((s) => s.startsWith("[pass] worker:")));
  // The Console form, which names the skills.
  assert.match(await readFile(worker, "utf8"), /^skillPath: /m);
  assert.equal(await readFile(settings, "utf8"), "{}\n");
  stdout.length = 0;
  assert.equal(await main(["--fix"], options), 0);
  assert.ok(!stdout.some((s) => s.startsWith("[fixed]")));
});

test("doctor --fix does not remove a shadowing definition", async (t) => {
  const { f, stdout, options } = await cli(t);
  const shadow = join(f.repoRoot, ".pi/agents/reviewer.md");
  await mkdir(join(f.repoRoot, ".pi/agents"), { recursive: true });
  await writeFile(
    shadow,
    "---\nname: reviewer\ndescription: x\ntools: read\n---\nhi\n",
  );
  assert.equal(await main(["--fix"], options), 1);
  assert.ok(
    stdout.some((s) => s.includes(shadow)),
    stdout.join("\n"),
  );
  assert.equal(await readFile(shadow, "utf8").then(Boolean), true);
});

test("doctor CLI prints diagnostics and fails only for failures or invalid input", async (t) => {
  const { f, stdout, stderr, options } = await cli(t);
  assert.equal(await main([], options), 0);
  assert.ok(stdout.some((s) => /^\[warn\] trusted authors:/.test(s)));
  assert.ok(stdout.some((s) => /^\[pass\] Pi smoke:/.test(s)));
  f.host.checkCli = async () => ({
    ok: false,
    message: "please install host CLI",
  });
  assert.equal(await main([], options), 1);
  assert.ok(stdout.some((s) => /^\[fail\] host CLI: please install/.test(s)));
  assert.equal(await main(["--bad"], options), 1);
  assert.equal(await main(["--fix", "--fix"], options), 1);
  stdout.length = 0;
  assert.equal(await main(["--help"], options), 0);
  assert.match(stdout.join("\n"), /Usage: patchmill doctor \[--fix\]/);
  await writeFile(
    join(f.repoRoot, "patchmill.config.json"),
    '{"retired":true}',
  );
  assert.equal(await main([], options), 1);
  assert.match(stderr.join("\n"), /retired/);
});

test("skills check ignores a null selection skill", async (t) => {
  const f = await fixture(t);
  assert.equal(f.config.skills.selection, null);
  const checks = await runDoctorChecks(f.deps);
  assert.equal(checks.find((c) => c.name === "skills")!.status, "pass");
});

test("skills check reports a missing selection skill", async (t) => {
  const f = await fixture(t);
  f.config.skills.selection = "missing/skill";
  const checks = await runDoctorChecks(f.deps);
  const skills = checks.find((c) => c.name === "skills")!;
  assert.equal(skills.status, "fail");
  assert.ok(skills.message.includes(join("missing/skill", "SKILL.md")));
});

test("the selection check warns about a deprecated skill and a missing hook", async (t) => {
  const f = await fixture(t);
  const results = async () => {
    const checks = await runDoctorChecks(f.deps);
    return ["skills", "selection"].map((name) => {
      const found = checks.find((check) => check.name === name)!;
      return [found.status, found.message];
    });
  };
  await writeFile(join(f.repoRoot, "rank.mjs"), "");
  f.config.selectionHook = "rank.mjs";
  assert.deepEqual(await results(), [
    ["pass", "Ready"],
    ["pass", "Ready"],
  ]);

  // The hook wins, so the missing skill does not matter.
  f.config.skills.selection = "missing/skill";
  f.config.selectionHook = "scripts/absent.mjs";
  const ignored =
    "skills.selection is deprecated and ignored, because selectionHook is set. Remove skills.selection.";
  const missing = "Missing selection hook: scripts/absent.mjs";
  assert.deepEqual(await results(), [
    ["pass", "Ready"],
    ["warn", `${ignored}; ${missing}`],
  ]);

  f.config.skills.selection = null;
  assert.deepEqual((await results())[1], ["warn", missing]);

  delete f.config.selectionHook;
  f.config.skills.selection = f.config.skills.triage;
  assert.deepEqual(await results(), [
    ["pass", "Ready"],
    [
      "warn",
      "skills.selection is deprecated and will be removed in a later release. Use selectionHook instead.",
    ],
  ]);
});

function fakeControlPlane(failure?: ControlPlaneError) {
  const calls: string[] = [];
  let connected = 0;
  const connect = (() => {
    connected++;
    return {
      url: "http://127.0.0.1:4281",
      health: async () => {
        calls.push("health");
        // /health needs no token, so only an outage fails it.
        if (failure?.kind === "transport" || failure?.kind === "unavailable")
          throw failure;
      },
      issues: async () => {
        calls.push("issues");
        if (failure) throw failure;
        return { issues: [], syncedAt: null };
      },
    } as unknown as ReturnType<typeof connectControlPlane>;
  }) as typeof connectControlPlane;
  return { connect, calls, connected: () => connected };
}

test("doctor checks the control plane instead of labels or state", async (t) => {
  const f = await fixture(t);
  f.config.workflow.stateTracking = "control-plane";
  const cp = fakeControlPlane();
  const checks = await runDoctorChecks({
    ...f.deps,
    connectControlPlane: cp.connect,
  });
  const names = checks.map((c) => c.name);
  assert.equal(names.includes("labels"), false);
  assert.equal(names.includes("state"), false);
  assert.deepEqual(
    checks.find((c) => c.name === "control plane"),
    { name: "control plane", status: "pass", message: "http://127.0.0.1:4281" },
  );
  assert.deepEqual(cp.calls, ["health", "issues"]);
  assert.deepEqual(f.host.state().calls, ["checkCli"]);
  assert.deepEqual(f.probes, [".worktrees", "custom/runs", "custom/agent"]);
});

for (const failure of [
  new ControlPlaneError(
    "transport",
    "Cannot reach the control plane at http://127.0.0.1:4281: fetch failed",
  ),
  new ControlPlaneError(
    "unavailable",
    "Control plane: The database cannot serve requests.",
  ),
  new ControlPlaneError(
    "unauthorized",
    "Control plane: Unauthorized.",
    "unauthorized",
  ),
  new ControlPlaneError(
    "conflict",
    "Control plane: This control plane serves another repository.",
    "repository-conflict",
  ),
])
  test(`doctor fails the control-plane check on ${failure.kind}`, async (t) => {
    const f = await fixture(t);
    f.config.workflow.stateTracking = "control-plane";
    const checks = await runDoctorChecks({
      ...f.deps,
      connectControlPlane: fakeControlPlane(failure).connect,
    });
    assert.deepEqual(
      checks.find((c) => c.name === "control plane"),
      {
        name: "control plane",
        status: "fail",
        message: failure.message,
      },
    );
  });

for (const stateTracking of ["labels", "local"] as const)
  test(`doctor in ${stateTracking} mode never connects to a control plane`, async (t) => {
    const f = await fixture(t);
    f.config.workflow.stateTracking = stateTracking;
    const cp = fakeControlPlane();
    const checks = await runDoctorChecks({
      ...f.deps,
      connectControlPlane: cp.connect,
    });
    assert.equal(cp.connected(), 0);
    assert.equal(
      checks.some((c) => c.name === "control plane"),
      false,
    );
  });
