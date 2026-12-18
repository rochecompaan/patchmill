import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  claimRetro,
  finishRetro,
  newestClaimedRetro,
  type RetroEnd,
} from "./retro-record.ts";

const now = () => new Date("2026-11-27T09:15:00Z");
const merged: RetroEnd = { kind: "merged", pullRequest: 41 };

async function issueDir(t: TestContext) {
  const dir = await fs.mkdtemp(join(tmpdir(), "retro-record-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(join(dir, "console"));
  await fs.writeFile(join(dir, "lock"), "");
  return dir;
}

async function attempt(dir: string, runId: string, startedAt?: string) {
  await fs.mkdir(join(dir, runId), { recursive: true });
  await fs.writeFile(
    join(dir, runId, "result.json"),
    JSON.stringify({ runId, ...(startedAt ? { startedAt } : {}) }),
  );
}

async function record(dir: string, retroId: string) {
  return JSON.parse(
    await fs.readFile(join(dir, "retros", retroId, "retro.json"), "utf8"),
  ) as Record<string, unknown>;
}

test("the first claim covers every run folder with a result, oldest first", async (t) => {
  const dir = await issueDir(t);
  await attempt(dir, "20261127-090000-bbbb", "2026-11-27T07:00:00.000Z");
  await attempt(dir, "20261124-101500-aaaa", "2026-11-24T08:15:00.000Z");
  const scope = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "file-issues",
    now,
  });
  assert.ok(scope);
  assert.deepEqual(scope.runIds, [
    "20261124-101500-aaaa",
    "20261127-090000-bbbb",
  ]);
  assert.equal(scope.since, "2026-11-24T08:15:00.000Z");
  assert.equal(scope.findings, join(scope.dir, "findings.md"));
  const saved = await record(dir, scope.retroId);
  assert.equal(saved.version, 1);
  assert.equal(saved.end, "merged-41");
  assert.equal(saved.status, "started");
  assert.equal(saved.mode, "file-issues");
});

test("a second claim for the same end returns undefined, also after failed", async (t) => {
  const dir = await issueDir(t);
  await attempt(dir, "20261124-101500-aaaa", "2026-11-24T08:15:00.000Z");
  const first = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "findings-only",
    now,
  });
  assert.ok(first);
  await finishRetro(first, "failed", "Pi exited 1");
  await attempt(dir, "20261128-101500-cccc", "2026-11-28T08:15:00.000Z");
  assert.equal(
    await claimRetro({ issueDir: dir, end: merged, mode: "file-issues", now }),
    undefined,
  );
});

test("a later end covers only uncovered run folders", async (t) => {
  const dir = await issueDir(t);
  await attempt(dir, "20261124-101500-aaaa", "2026-11-24T08:15:00.000Z");
  const first = await claimRetro({
    issueDir: dir,
    end: { kind: "needs-info", runId: "20261124-101500-aaaa" },
    mode: "file-issues",
    now,
  });
  assert.ok(first);
  await attempt(dir, "20261127-090000-bbbb", "2026-11-27T07:00:00.000Z");
  const second = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "file-issues",
    now: () => new Date("2026-11-27T09:16:00Z"),
  });
  assert.ok(second);
  assert.deepEqual(second.runIds, ["20261127-090000-bbbb"]);
  assert.equal(second.since, "2026-11-27T07:00:00.000Z");
});

test("no uncovered run folder gives no claim", async (t) => {
  const dir = await issueDir(t);
  assert.equal(
    await claimRetro({ issueDir: dir, end: merged, mode: "file-issues", now }),
    undefined,
  );
  await attempt(dir, "20261124-101500-aaaa", "2026-11-24T08:15:00.000Z");
  assert.ok(
    await claimRetro({
      issueDir: dir,
      end: { kind: "needs-info", runId: "20261124-101500-aaaa" },
      mode: "file-issues",
      now,
    }),
  );
  assert.equal(
    await claimRetro({ issueDir: dir, end: merged, mode: "file-issues", now }),
    undefined,
  );
});

test("a run folder without result.json is not covered", async (t) => {
  const dir = await issueDir(t);
  await fs.mkdir(join(dir, "20261124-101500-dead", "sessions"), {
    recursive: true,
  });
  await attempt(dir, "20261125-101500-aaaa", "2026-11-25T08:15:00.000Z");
  const scope = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "file-issues",
    now,
  });
  assert.deepEqual(scope?.runIds, ["20261125-101500-aaaa"]);
});

test("an unreadable retro.json does not block a claim", async (t) => {
  const dir = await issueDir(t);
  await attempt(dir, "20261124-101500-aaaa", "2026-11-24T08:15:00.000Z");
  await fs.mkdir(join(dir, "retros", "broken"), { recursive: true });
  await fs.writeFile(join(dir, "retros", "broken", "retro.json"), "{");
  const scope = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "file-issues",
    now,
  });
  assert.deepEqual(scope?.runIds, ["20261124-101500-aaaa"]);
});

for (const status of ["done", "failed", "skipped"] as const) {
  test(`finishRetro records ${status} and blocks a later claim for the end`, async (t) => {
    const dir = await issueDir(t);
    await attempt(dir, "20261124-101500-aaaa", "2026-11-24T08:15:00.000Z");
    const scope = await claimRetro({
      issueDir: dir,
      end: merged,
      mode: "file-issues",
      now,
    });
    assert.ok(scope);
    await finishRetro(scope, status, `Retro ${status}.`, now);
    const saved = await record(dir, scope.retroId);
    assert.equal(saved.status, status);
    assert.equal(saved.summary, `Retro ${status}.`);
    assert.equal(saved.finishedAt, now().toISOString());
    await attempt(dir, "20261128-101500-cccc", "2026-11-28T08:15:00.000Z");
    assert.equal(
      await claimRetro({
        issueDir: dir,
        end: merged,
        mode: "file-issues",
        now,
      }),
      undefined,
    );
  });
}

async function twoClaims(t: TestContext) {
  const dir = await issueDir(t);
  const a = "20261124-101500-aaaa";
  const b = "20261125-101500-bbbb";
  const c = "20261126-101500-cccc";
  await attempt(dir, a, "2026-11-24T08:15:00.000Z");
  const first = await claimRetro({
    issueDir: dir,
    end: { kind: "needs-info", runId: a },
    mode: "findings-only",
    now: () => new Date("2026-11-24T09:00:00Z"),
  });
  await attempt(dir, b, "2026-11-25T08:15:00.000Z");
  await attempt(dir, c, "2026-11-26T08:15:00.000Z");
  const second = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "file-issues",
    now: () => new Date("2026-11-27T09:00:00Z"),
  });
  assert.ok(first && second);
  return { dir, a, b, c, first, second };
}

const retroPath = (dir: string, retroId: string) =>
  join(dir, "retros", retroId, "retro.json");

test("newest claimed Retro is undefined without a claim", async (t) => {
  const dir = await issueDir(t);
  assert.equal(await newestClaimedRetro(join(dir, "missing")), undefined);
  assert.equal(await newestClaimedRetro(dir), undefined);
  await fs.mkdir(join(dir, "retros"));
  assert.equal(await newestClaimedRetro(dir), undefined);
});

test("newest claimed Retro is the newer claim and writes nothing", async (t) => {
  const { dir, b, c, first, second } = await twoClaims(t);
  const before = await Promise.all(
    [first, second].map((s) => fs.readFile(retroPath(dir, s.retroId), "utf8")),
  );
  assert.deepEqual(await newestClaimedRetro(dir), {
    retroId: second.retroId,
    end: "merged-41",
    runIds: [b, c],
    since: second.since,
  });
  const after = await Promise.all(
    [first, second].map((s) => fs.readFile(retroPath(dir, s.retroId), "utf8")),
  );
  assert.deepEqual(after, before);
  assert.deepEqual(
    (await fs.readdir(join(dir, "retros"))).sort(),
    [first.retroId, second.retroId].sort(),
  );
});

// newRunId uses local time, so folder names do not give the claim order.
test("newest claimed Retro orders by claim time", async (t) => {
  const { dir, second } = await twoClaims(t);
  const renamed = "00000000-000000-0000";
  await fs.rename(
    join(dir, "retros", second.retroId),
    join(dir, "retros", renamed),
  );
  const newest = await newestClaimedRetro(dir);
  assert.equal(newest?.retroId, renamed);
  assert.equal(newest?.end, "merged-41");
});

// Falling back to an older record would show the Retro of another end.
test("a damaged record rejects without fallback", async (t) => {
  const { dir, first, second } = await twoClaims(t);
  const path = retroPath(dir, second.retroId);
  const original = JSON.parse(await fs.readFile(path, "utf8")) as Record<
    string,
    unknown
  >;
  const damaged: (string | Record<string, unknown>)[] = [
    "{",
    { end: undefined },
    { end: "anything" },
    { end: "merged-0" },
    { since: "yesterday" },
    { startedAt: undefined },
    { runIds: ["../other"] },
    { runIds: [] },
    { runIds: ["a\u0000b"] },
    { runIds: ["console"] },
    { end: "needs-info-a\u0000b" },
    { end: "needs-info-.." },
  ];
  for (const change of damaged) {
    await fs.writeFile(
      path,
      typeof change === "string"
        ? change
        : JSON.stringify({ ...original, ...change }),
    );
    await assert.rejects(
      newestClaimedRetro(dir),
      (error: Error) => error.message === `Damaged Retro record: ${path}`,
      JSON.stringify(change),
    );
  }
  await fs.writeFile(path, JSON.stringify(original));
  const older = retroPath(dir, first.retroId);
  await fs.writeFile(older, "{");
  await assert.rejects(newestClaimedRetro(dir), /Damaged Retro record:/);
});

test("a removed run folder keeps its run ID", async (t) => {
  const dir = await issueDir(t);
  const a = "20261124-101500-aaaa";
  await attempt(dir, a, "2026-11-24T08:15:00.000Z");
  assert.ok(
    await claimRetro({
      issueDir: dir,
      end: merged,
      mode: "findings-only",
      now,
    }),
  );
  await fs.rm(join(dir, a), { recursive: true });
  assert.deepEqual((await newestClaimedRetro(dir))?.runIds, [a]);
});

// A link would let the collector read the sessions of another issue.
test("a run ID that is not a real folder rejects", async (t) => {
  const dir = await issueDir(t);
  const other = await fs.mkdtemp(join(tmpdir(), "retro-record-other-"));
  t.after(() => fs.rm(other, { recursive: true, force: true }));
  const a = "20261124-101500-aaaa";
  await attempt(dir, a, "2026-11-24T08:15:00.000Z");
  const scope = await claimRetro({
    issueDir: dir,
    end: merged,
    mode: "findings-only",
    now,
  });
  assert.ok(scope);
  await fs.rm(join(dir, a), { recursive: true });
  await fs.symlink(other, join(dir, a));
  await assert.rejects(
    newestClaimedRetro(dir),
    (error: Error) =>
      error.message ===
      `Damaged Retro record: ${retroPath(dir, scope.retroId)}`,
  );
  await fs.rm(join(dir, a));
  await fs.writeFile(join(dir, a), "");
  await assert.rejects(newestClaimedRetro(dir), /Damaged Retro record:/);
});

// A link would report the Issue run end of another issue.
test("a linked Retro folder or record rejects", async (t) => {
  const other = await issueDir(t);
  await attempt(other, "20261124-101500-zzzz", "2026-11-24T08:15:00.000Z");
  const foreign = await claimRetro({
    issueDir: other,
    end: merged,
    mode: "findings-only",
    now,
  });
  assert.ok(foreign);
  const dir = await issueDir(t);
  await fs.symlink(join(other, "retros"), join(dir, "retros"));
  await assert.rejects(newestClaimedRetro(dir), /Damaged Retro record:/);
  await fs.rm(join(dir, "retros"));
  await fs.mkdir(join(dir, "retros", "20261127-091500-abcd"), {
    recursive: true,
  });
  const linked = join(dir, "retros", "20261127-091500-abcd", "retro.json");
  await fs.symlink(retroPath(other, foreign.retroId), linked);
  await assert.rejects(
    newestClaimedRetro(dir),
    (error: Error) => error.message === `Damaged Retro record: ${linked}`,
  );
});

test("an unlistable issue folder rejects", async (t) => {
  const dir = await issueDir(t);
  const file = join(dir, "not-a-folder");
  await fs.writeFile(file, "");
  await assert.rejects(newestClaimedRetro(file), { code: "ENOTDIR" });
});
