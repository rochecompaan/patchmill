import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { endSourceFile, writeSourceFile } from "./usage-source-file.ts";

test("writeSourceFile and endSourceFile keep the producer and add the end", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-source-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const warnings: string[] = [];
  const warn = (text: string) => warnings.push(text);
  await writeSourceFile(dir, { issue: 4, warn });
  const now = () => new Date("2026-12-14T10:00:00.000Z");
  await endSourceFile(dir, { now, warn });
  const value = JSON.parse(
    await fs.readFile(join(dir, "source.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(value.issue, 4);
  assert.equal(value.pid, process.pid);
  assert.equal(typeof value.host, "string");
  assert.equal(value.endedAt, "2026-12-14T10:00:00.000Z");
  assert.deepEqual(warnings, []);
  assert.deepEqual(await fs.readdir(dir), ["source.json"]);
});

test("writeSourceFile into a read-only folder warns and resolves", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permissions");
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-source-"));
  t.after(async () => {
    await fs.chmod(dir, 0o700);
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.chmod(dir, 0o500);
  const warnings: string[] = [];
  await writeSourceFile(dir, { warn: (text) => warnings.push(text) });
  await endSourceFile(dir, {
    now: () => new Date(),
    warn: (text) => warnings.push(text),
  });
  assert.deepEqual(warnings, [
    "Could not write the usage source file.",
    "Could not mark the usage source as ended.",
  ]);
});

test(
  "endSourceFile does not block on a FIFO named source.json",
  { timeout: 10_000 },
  async (t) => {
    if (process.platform === "win32") return t.skip("no FIFOs");
    const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-source-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    execFileSync("mkfifo", [join(dir, "source.json")]);
    const warnings: string[] = [];
    await endSourceFile(dir, {
      now: () => new Date(),
      warn: (text) => warnings.push(text),
    });
    assert.ok(warnings.length <= 1);
  },
);
