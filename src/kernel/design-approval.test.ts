import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Approval } from "./approval.ts";
import { designApproved } from "./design-approval.ts";

const skipped: Approval = { required: false, reason: "skipped" };
const merged: Approval = { ...skipped, merged: true };
const approvals = { spec: skipped, plan: skipped };

async function issueDirectory(
  t: TestContext,
  results: Record<string, string | null> = {},
) {
  const issueDir = await fs.mkdtemp(join(tmpdir(), "design-approval-"));
  t.after(() => fs.rm(issueDir, { recursive: true, force: true }));
  for (const [runId, content] of Object.entries(results)) {
    await fs.mkdir(join(issueDir, runId));
    if (content !== null)
      await fs.writeFile(join(issueDir, runId, "result.json"), content);
  }
  return issueDir;
}

test("a design that nobody approved is not approved", async (t) => {
  const issueDir = await issueDirectory(t);
  assert.equal(
    await designApproved({ approvals, issueDir, sessions: [{}] }),
    false,
  );
  assert.equal(
    await designApproved({
      approvals,
      issueDir: join(issueDir, "absent"),
      sessions: [],
    }),
    false,
  );
});

test("a merged planning pull request approves the design", async (t) => {
  const issueDir = await issueDirectory(t);
  for (const stage of ["spec", "plan"] as const)
    assert.equal(
      await designApproved({
        approvals: { ...approvals, [stage]: merged },
        issueDir,
        sessions: [],
      }),
      true,
      stage,
    );
});

test("a chat approval in this Run attempt approves the design", async (t) => {
  const issueDir = await issueDirectory(t);
  assert.equal(
    await designApproved({
      approvals,
      issueDir,
      sessions: [{ planningApproval: "no-pr" }, {}],
    }),
    true,
  );
});

test("a chat approval in an earlier Run attempt approves the design", async (t) => {
  const issueDir = await issueDirectory(t, {
    "run-1": JSON.stringify({
      sessions: [{ phase: "planning", planningApproval: "pr" }],
    }),
    "run-2": JSON.stringify({ sessions: [{ phase: "implementation" }] }),
  });
  assert.equal(
    await designApproved({ approvals, issueDir, sessions: [] }),
    true,
  );
});

test("earlier records without an approval, or damaged ones, approve nothing", async (t) => {
  const issueDir = await issueDirectory(t, {
    "run-1": JSON.stringify({ sessions: [{ phase: "planning" }] }),
    "run-2": "{ not json",
    "run-3": null,
    "run-4": "null",
    "run-5": JSON.stringify({ sessions: [null] }),
    "run-6": JSON.stringify({ sessions: "none" }),
  });
  assert.equal(
    await designApproved({ approvals, issueDir, sessions: [] }),
    false,
  );
});
