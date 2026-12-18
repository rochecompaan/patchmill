import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { claimRetro } from "../../../kernel/retro-record.ts";
import {
  collectRetroSources,
  renderRetroSourceMap,
} from "../../../kernel/retro-sources.ts";
import { runCommand } from "../../../process/command.ts";
import { main } from "./main.ts";

const RUN = "20261124-101500-aaaa";

async function harness(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-retro-"));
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
    async attempt() {
      const sessions = join(issueDir, RUN, "sessions", "1");
      await mkdir(sessions, { recursive: true });
      await writeFile(
        join(issueDir, RUN, "result.json"),
        JSON.stringify({ runId: RUN, startedAt: "2026-11-24T08:15:00.000Z" }),
      );
      await writeFile(
        join(sessions, "session.jsonl"),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            model: "claude-opus-5-5",
            usage: { input: 100, output: 10 },
          },
        }),
      );
    },
    claim() {
      return claimRetro({
        issueDir,
        end: { kind: "merged", pullRequest: 41 },
        mode: "findings-only",
        now: () => new Date("2026-11-27T09:00:00Z"),
      });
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

test("retro sources prints the newest claim", async (t) => {
  const h = await harness(t);
  await h.attempt();
  const scope = await h.claim();
  assert.ok(scope);
  const map = renderRetroSourceMap(
    await collectRetroSources(scope, h.issueDir),
    { issueDir: h.issueDir, since: scope.since },
  );
  assert.equal(await h.run(["sources", "--issue", "7"]), 0);
  assert.deepEqual(h.stderr, []);
  assert.equal(
    h.stdout.join("\n"),
    [
      `Retro ${scope.retroId} covers Issue run end merged-41.`,
      "",
      map.replace(/\n$/u, ""),
    ].join("\n"),
  );
  assert.match(map, /sessions\/1\/session\.jsonl/);
});

test("retro sources without a claim exits 1", async (t) => {
  const h = await harness(t);
  await h.attempt();
  assert.equal(await h.run(["sources", "--issue", "7"]), 1);
  assert.deepEqual(h.stdout, []);
  assert.deepEqual(h.stderr, ["Issue #7: no Retro has been claimed."]);
});

test("retro sources reports a damaged record", async (t) => {
  const h = await harness(t);
  await h.attempt();
  const scope = await h.claim();
  assert.ok(scope);
  await writeFile(join(scope.dir, "retro.json"), "{");
  assert.equal(await h.run(["sources", "--issue", "7"]), 1);
  assert.deepEqual(h.stdout, []);
  assert.equal(h.stderr.length, 1);
  assert.match(
    h.stderr[0]!,
    /^Issue #7: Retro sources unavailable: Damaged Retro record:/,
  );
});

// A link would report or read the sessions of another issue.
test("retro sources rejects a link anywhere below its sources", async (t) => {
  for (const linked of [
    "sessions/1",
    "sessions",
    "console",
    "sessions/1/child.jsonl",
    "history.jsonl",
  ]) {
    const h = await harness(t);
    await h.attempt();
    assert.ok(await h.claim());
    const other = await mkdtemp(join(tmpdir(), "patchmill-retro-other-"));
    t.after(() => rm(other, { recursive: true, force: true }));
    const target = join(other, "target.jsonl");
    await writeFile(target, "{}\n");
    const path =
      linked === "console"
        ? join(h.issueDir, "console")
        : join(h.issueDir, RUN, linked);
    await rm(path, { recursive: true, force: true });
    await symlink(linked.endsWith(".jsonl") ? target : other, path);
    assert.equal(await h.run(["sources", "--issue", "7"]), 1, linked);
    assert.deepEqual(h.stdout, []);
    assert.deepEqual(h.stderr, [
      `Issue #7: Retro sources unavailable: Link below the issue folder: ${path}`,
    ]);
  }
});

// The map is best effort: an unrelated file must not hide it.
test("retro sources ignores an ordinary file next to the sessions", async (t) => {
  const h = await harness(t);
  await h.attempt();
  assert.ok(await h.claim());
  await writeFile(join(h.issueDir, RUN, "sessions", ".DS_Store"), "");
  assert.equal(await h.run(["sources", "--issue", "7"]), 0);
  assert.match(h.stdout.join("\n"), /sessions\/1\/session\.jsonl/);
});

test("retro needs the sources subcommand", async (t) => {
  const h = await harness(t);
  for (const args of [
    [],
    ["list", "--issue", "7"],
    ["sources"],
    ["sources", "--issue", "0"],
    ["sources", "--issue", "7", "extra"],
  ]) {
    assert.equal(await h.run(args), 1, args.join(" "));
    assert.match(h.stderr.join("\n"), /Usage: patchmill retro sources/);
    assert.deepEqual(h.stdout, []);
  }
});

test("retro sources --help prints the usage without config", async (t) => {
  const h = await harness(t);
  await rm(join(h.root, CONFIG_FILE));
  for (const arg of ["--help", "-h", "help"]) {
    assert.equal(await h.run(["sources", arg]), 0, arg);
    assert.match(h.stdout.join("\n"), /Usage: patchmill retro sources/);
    assert.deepEqual(h.stderr, []);
  }
});

test("registered retro help works without repository configuration", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "patchmill-retro-help-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await runCommand(
    process.execPath,
    [join(process.cwd(), "bin/patchmill.ts"), "retro", "--help"],
    { cwd: root },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Usage: patchmill retro/);
  assert.equal(result.stderr, "");
});
