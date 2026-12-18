import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { runCommand } from "../../../process/command.ts";
import { checkReviewerRole } from "../doctor/reviewer-role.ts";

import * as init from "./main.ts";
async function harness(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-init-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal((await runCommand("git", ["init"], { cwd: root })).code, 0);
  const packageRoot = join(root, "package");
  const scripts = join(packageRoot, "workflow-scripts/github-gh");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "cleanup"), "#!/bin/bash\nexit 0\n", {
    mode: 0o755,
  });
  await writeFile(join(packageRoot, "package.json"), '{"version":"1.2.3"}');
  for (const dir of ["skills", "node_modules"])
    await symlink(join(process.cwd(), dir), join(packageRoot, dir), "dir");
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    root,
    stdout,
    stderr,
    options: {
      repoRoot: root,
      packageRoot,
      host: {
        checkCli: async () => ({ ok: true, message: "ready", login: "alice" }),
      },
      output: {
        stdout: (line: string) => stdout.push(line),
        stderr: (line: string) => stderr.push(line),
      },
    },
  };
}

for (const [provider, login, expected] of [
  ["github-gh", undefined, "alice"],
  ["forgejo-tea", undefined, ""],
  ["github-gh", "explicit", "explicit"],
  ["forgejo-tea", "work", "work"],
] as const) {
  test(`${provider} stores ${expected || "the empty default"} with login flag ${login}`, async (t) => {
    const f = await harness(t);
    const args = ["--provider", provider, ...(login ? ["--login", login] : [])];
    assert.equal(await init.main(args, f.options), 0, f.stderr.join("\n"));
    const path = join(f.root, CONFIG_FILE);
    const bytes = await readFile(path, "utf8");
    assert.equal(JSON.parse(bytes).host.provider, provider);
    assert.equal(JSON.parse(bytes).host.login, expected);
    const before = (await stat(path)).mtimeMs;
    f.stdout.length = 0;
    assert.equal(await init.main(args, f.options), 0);
    assert.equal(await readFile(path, "utf8"), bytes);
    assert.equal((await stat(path)).mtimeMs, before);
    assert.equal(f.stdout.length, 6);
    assert.ok(
      f.stdout.some((line) => /^Workflow scripts: 0 written,/.test(line)),
    );
    assert.ok(
      f.stdout.every((line) => /unchanged|ready/i.test(line)),
      f.stdout.join("\n"),
    );
  });
}

test("existing configuration bytes and host flags win, with configured agent and runtime excludes", async (t) => {
  const f = await harness(t);
  const bytes =
    '{ "host": {"provider":"forgejo-tea","login":"work"}, "pi":{"agentDir":"local/agent"}, "paths":{"worktreeDir":"local/trees","runsDir":"local/runs"}}\n';
  await writeFile(join(f.root, CONFIG_FILE), bytes);
  assert.equal(
    await init.main(
      ["--provider", "github-gh", "--login", "ignored"],
      f.options,
    ),
    0,
  );
  assert.equal(await readFile(join(f.root, CONFIG_FILE), "utf8"), bytes);
  await stat(join(f.root, "local/agent/agents/reviewer.md"));
  await stat(join(f.root, ".patchmill/skills/patchmill-planning/SKILL.md"));
  const excludes = await readFile(join(f.root, ".git/info/exclude"), "utf8");
  for (const path of ["local/agent/", "local/trees/", "local/runs/"])
    assert.ok(excludes.split("\n").includes(path));
});

test("invalid configuration fails before host probes and provisioning", async (t) => {
  const f = await harness(t);
  await writeFile(join(f.root, CONFIG_FILE), '{"host":{"wrong":true}}');
  assert.equal(
    await init.main([], {
      ...f.options,
      host: { checkCli: async () => assert.fail("host probed") },
    }),
    1,
  );
  assert.match(f.stderr.join("\n"), /host.wrong/);
  await assert.rejects(stat(join(f.root, ".patchmill")));
});

for (const thrown of [false, true]) {
  test(`host readiness failure warns without blocking local provisioning (thrown=${thrown})`, async (t) => {
    const f = await harness(t);
    assert.equal(
      await init.main([], {
        ...f.options,
        host: {
          checkCli: async () => {
            if (thrown) throw new Error("offline");
            return { ok: false, message: "offline" };
          },
        },
      }),
      0,
    );
    assert.match(f.stderr.join("\n"), /warning.*offline/i);
    assert.equal(
      JSON.parse(await readFile(join(f.root, CONFIG_FILE), "utf8")).host.login,
      "",
    );
    await stat(join(f.root, ".patchmill/pi-agent/agents/reviewer.md"));
  });
}

test("registered init rejects invalid flags before provisioning and serves help", async (t) => {
  const f = await harness(t);
  for (const args of [["--provider", "bad"], ["--login"], ["--wat"]]) {
    const result = await runCommand(
      process.execPath,
      [join(process.cwd(), "bin/patchmill.ts"), "init", ...args],
      { cwd: f.root },
    );
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stderr, /Unknown command: init/);
    await assert.rejects(stat(join(f.root, CONFIG_FILE)));
  }
  const result = await runCommand(
    process.execPath,
    [join(process.cwd(), "bin/patchmill.ts"), "init", "--help"],
    { cwd: f.root },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Usage: patchmill init/);
});

test("fresh init resolves a command-capable reviewer in the isolated agent directory", async (t) => {
  const f = await harness(t);
  const home = join(f.root, "home");
  await mkdir(home);
  const earlier = process.env.HOME;
  t.after(() => {
    process.env.HOME = earlier;
  });
  process.env.HOME = home;
  assert.equal(await init.main([], f.options), 0, f.stderr.join("\n"));
  assert.ok(f.stdout.includes("Agent directory: written"), f.stdout.join("\n"));
  assert.deepEqual(
    await checkReviewerRole({
      repoRoot: f.root,
      agentDir: ".patchmill/pi-agent",
      timeoutMinutes: null,
    }),
    { ok: true },
  );
});

for (const existing of [false, true]) {
  test(`installs workflow scripts into an ${existing ? "empty" : "absent"} directory`, async (t) => {
    const f = await harness(t);
    const destination = join(f.root, ".patchmill/workflow-scripts");
    if (existing) await mkdir(destination, { recursive: true });
    assert.equal(await init.main([], f.options), 0, f.stderr.join("\n"));
    assert.equal(
      await readFile(join(destination, "github-gh/cleanup"), "utf8"),
      "#!/bin/bash\nexit 0\n",
    );
    assert.match(
      f.stdout.join("\n"),
      /Workflow scripts: 2 written, 0 unchanged/,
    );
    await assert.rejects(
      stat(join(f.root, ".patchmill/skills/patchmill-workflow-scripts")),
      { code: "ENOENT" },
    );
  });
}

test("refuses unmanaged workflow scripts before writing configuration or skills", async (t) => {
  const f = await harness(t);
  const destination = join(f.root, ".patchmill/workflow-scripts/github-gh");
  await mkdir(destination, { recursive: true });
  const local = join(destination, "cleanup");
  await writeFile(local, "local bytes\n");
  assert.equal(await init.main([], f.options), 1);
  assert.match(f.stderr.join("\n"), /\.patchmill\/workflow-scripts/);
  assert.equal(await readFile(local, "utf8"), "local bytes\n");
  await assert.rejects(stat(join(f.root, CONFIG_FILE)), { code: "ENOENT" });
  await assert.rejects(stat(join(f.root, ".patchmill/skills")), {
    code: "ENOENT",
  });
});

test("refuses edited managed workflow scripts before any write (R2-2)", async (t) => {
  const f = await harness(t);
  assert.equal(await init.main([], f.options), 0, f.stderr.join("\n"));
  const local = join(f.root, ".patchmill/workflow-scripts/github-gh/cleanup");
  await writeFile(local, "local bytes\n");
  f.stderr.length = 0;
  assert.equal(await init.main([], f.options), 1);
  assert.match(f.stderr.join("\n"), /github-gh\/cleanup/);
  assert.equal(await readFile(local, "utf8"), "local bytes\n");
});

test("refuses a dangling workflow scripts link before any write (R4-3)", async (t) => {
  const f = await harness(t);
  await mkdir(join(f.root, ".patchmill"), { recursive: true });
  await symlink(
    join(f.root, "missing"),
    join(f.root, ".patchmill/workflow-scripts"),
  );
  assert.equal(await init.main([], f.options), 1);
  assert.match(f.stderr.join("\n"), /symbolic link/);
  await assert.rejects(stat(join(f.root, CONFIG_FILE)), { code: "ENOENT" });
  await assert.rejects(stat(join(f.root, ".patchmill/skills")), {
    code: "ENOENT",
  });
});

test("init removes a script that the package retired (R4-6)", async (t) => {
  const f = await harness(t);
  const source = join(
    f.options.packageRoot,
    "workflow-scripts/github-gh/retired",
  );
  await writeFile(source, "#!/bin/bash\n", { mode: 0o755 });
  assert.equal(await init.main([], f.options), 0, f.stderr.join("\n"));
  const installed = join(f.root, ".patchmill/workflow-scripts");
  await stat(join(installed, "github-gh/retired"));
  await rm(source);
  assert.equal(await init.main([], f.options), 0, f.stderr.join("\n"));
  await assert.rejects(stat(join(installed, "github-gh/retired")), {
    code: "ENOENT",
  });
  const manifest = JSON.parse(
    await readFile(join(installed, "patchmill-workflow-scripts.json"), "utf8"),
  );
  assert.deepEqual(
    manifest.files.map((file: { path: string }) => file.path),
    ["github-gh/cleanup"],
  );
});

test("init finishes a first install that stopped part way (R5-5, R6-3)", async (t) => {
  const f = await harness(t);
  const source = join(f.options.packageRoot, "workflow-scripts/forgejo-tea");
  await mkdir(source);
  await writeFile(join(source, "cleanup"), "#!/bin/bash\n", { mode: 0o755 });
  const installed = join(f.root, ".patchmill/workflow-scripts");
  // forgejo-tea comes first, so it is written before github-gh fails.
  const parent = join(installed, "github-gh");
  await mkdir(parent, { recursive: true });
  await chmod(parent, 0o555);
  t.after(() => chmod(parent, 0o755).catch(() => {}));
  assert.equal(await init.main([], f.options), 1);
  await stat(join(installed, "forgejo-tea/cleanup"));
  await chmod(parent, 0o755);
  f.stderr.length = 0;
  assert.equal(await init.main([], f.options), 0, f.stderr.join("\n"));
  await stat(join(installed, "github-gh/cleanup"));
});

test("refuses a copy of a packaged script that no manifest lists (R6-3)", async (t) => {
  const f = await harness(t);
  const destination = join(f.root, ".patchmill/workflow-scripts/github-gh");
  await mkdir(destination, { recursive: true });
  await writeFile(join(destination, "cleanup"), "#!/bin/bash\nexit 0\n");
  assert.equal(await init.main([], f.options), 1);
  assert.match(f.stderr.join("\n"), /\.patchmill\/workflow-scripts/);
  await assert.rejects(stat(join(f.root, CONFIG_FILE)), { code: "ENOENT" });
});
