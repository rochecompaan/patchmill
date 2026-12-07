import assert from "node:assert/strict";
import test from "node:test";
import { logReference } from "./log-reference.ts";

test("a log inside the repository gives a relative reference", () => {
  assert.equal(
    logReference({
      repoRoot: "/home/u/proj",
      runsDir: "/home/u/proj/.patchmill/runs",
      logPath: "/home/u/proj/.patchmill/runs/issue-42/r1/session-1.log",
    }),
    ".patchmill/runs/issue-42/r1/session-1.log",
  );
});

test("a log outside the repository names the runs directory setting", () => {
  assert.equal(
    logReference({
      repoRoot: "/home/u/proj",
      runsDir: "/var/patchmill/runs",
      logPath: "/var/patchmill/runs/issue-42/r1/session-1.log",
    }),
    "<paths.runsDir>/issue-42/r1/session-1.log",
  );
});
