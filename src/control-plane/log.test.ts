import assert from "node:assert/strict";
import { test } from "node:test";
import { createControlPlaneLog } from "./log.ts";

test("log writes one JSON line and drops token-like fields", () => {
  const lines: string[] = [];
  const log = createControlPlaneLog(
    (line) => lines.push(line),
    () => new Date("2026-12-04T10:00:00Z"),
  );
  log({
    level: "warn",
    op: "request",
    code: "unauthorized",
    issue: 4,
    token: "secret",
    Authorization: "Bearer secret",
    headers: "x",
    body: "y",
    runner: undefined,
  });
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.endsWith("\n"));
  assert.equal(lines[0]!.trim().includes("\n"), false);
  assert.deepEqual(JSON.parse(lines[0]!), {
    time: "2026-12-04T10:00:00.000Z",
    level: "warn",
    op: "request",
    code: "unauthorized",
    issue: 4,
  });
  assert.equal(lines[0]!.includes("secret"), false);
});
