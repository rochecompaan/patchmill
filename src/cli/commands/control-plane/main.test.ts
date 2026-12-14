import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { ControlPlaneError } from "../../../control-plane/client.ts";
import type {
  Assignment,
  AssignmentRow,
  TriageLockForceReleaseResponse,
} from "../../../control-plane/protocol.ts";
import { operatorName } from "../../operator-name.ts";
import { main } from "./main.ts";

const USAGE = `Usage: patchmill control-plane list
       patchmill control-plane abandon --assignment <id> --reason <text>
       patchmill control-plane pause --assignment <id>
       patchmill control-plane resume --assignment <id>
       patchmill control-plane triage release --reason <text>`;
const ID = "00000000-0000-4000-8000-000000000001";
const ASSIGNMENT: Assignment = {
  id: ID,
  issue: 7,
  runner: "local-0",
  state: "active",
  mode: "unattended",
  paused: false,
  createdAt: "2026-12-04T10:00:00.000Z",
  updatedAt: "2026-12-04T10:00:00.000Z",
};

async function harness(
  t: TestContext,
  stateTracking: "labels" | "local" | "control-plane" = "control-plane",
  answer: () => Promise<TriageLockForceReleaseResponse> = async () => ({
    result: "released",
    holder: "runner-2",
  }),
) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-cp-cmd-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ workflow: { stateTracking } }),
  );
  const stdout: string[] = [];
  const stderr: string[] = [];
  const requests: { requester: string; reason: string }[] = [];
  const calls: unknown[][] = [];
  let rows: AssignmentRow[] = [];
  let failure: Error | undefined;
  const answerWith = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
    if (failure) throw failure;
  };
  return {
    calls,
    setRows: (value: AssignmentRow[]) => {
      rows = value;
    },
    fail: (error: Error) => {
      failure = error;
    },
    stdout,
    stderr,
    requests,
    run: (args: string[]) =>
      main(args, {
        repoRoot: root,
        env: {},
        runner: async () => assert.fail("no command runs"),
        output: {
          stdout: (s: string) => stdout.push(s),
          stderr: (s: string) => stderr.push(s),
        },
        client: {
          forceReleaseTriageLock: async (input) => {
            requests.push(input);
            return answer();
          },
          assignments: async (filter) => {
            answerWith("assignments", filter);
            return rows;
          },
          abandonAssignment: async (id, input) => {
            answerWith("abandon", id, input);
            return { ...ASSIGNMENT, state: "abandoned" };
          },
          pauseAssignment: async (id, input) => {
            answerWith("pause", id, input);
            return { ...ASSIGNMENT, paused: true };
          },
          resumeAssignment: async (id, input) => {
            answerWith("resume", id, input);
            return ASSIGNMENT;
          },
        },
      }),
  };
}

const release = (reason: string) => ["triage", "release", "--reason", reason];

test("a forced release sends the operator name and the reason", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(release("runner crashed")), 0);
  assert.deepEqual(f.requests, [
    { requester: operatorName(), reason: "runner crashed" },
  ]);
  assert.deepEqual(f.stdout, [
    "Released the triage lock held by runner-2. Triage is due.",
  ]);
  assert.deepEqual(f.stderr, []);
});

test("a free lock prints that no one holds it and exits 0", async (t) => {
  const f = await harness(t, "control-plane", async () => ({ result: "free" }));
  assert.equal(await f.run(release("check")), 0);
  assert.deepEqual(f.stdout, ["No one holds the triage lock."]);
});

test("a missing or blank reason is an error before any request", async (t) => {
  const f = await harness(t);
  for (const args of [
    ["triage", "release"],
    ["triage", "release", "--reason"],
    release("   "),
    ["triage", "release", "--reason", "a", "b"],
  ]) {
    f.stderr.length = 0;
    assert.equal(await f.run(args), 1, JSON.stringify(args));
    assert.ok(f.stderr.length > 0);
  }
  assert.deepEqual(f.requests, []);
});

test("another subcommand prints the usage and exits 1", async (t) => {
  const f = await harness(t);
  for (const args of [[], ["list", "x"], ["triage", "take"], ["stop"]]) {
    f.stderr.length = 0;
    assert.equal(await f.run(args), 1);
    assert.deepEqual(f.stderr, [USAGE]);
  }
  assert.deepEqual(f.requests, []);
});

for (const mode of ["labels", "local"] as const) {
  test(`${mode} mode refuses control-plane commands`, async (t) => {
    const f = await harness(t, mode);
    assert.equal(await f.run(release("x")), 1);
    assert.deepEqual(f.stderr, [
      'patchmill control-plane requires workflow.stateTracking "control-plane".',
    ]);
    assert.deepEqual(f.requests, []);
  });
}

test("a client error exits 1 with its message", async (t) => {
  const f = await harness(t, "control-plane", async () => {
    throw new ControlPlaneError("unauthorized", "Control plane: Unauthorized.");
  });
  assert.equal(await f.run(release("x")), 1);
  assert.deepEqual(f.stderr, ["Control plane: Unauthorized."]);
});

test("--help prints the usage", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(["--help"]), 0);
  assert.ok(f.stdout.join("\n").startsWith(USAGE));
});

test("list prints one line per row, or that there are none", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(["list"]), 0);
  assert.deepEqual(f.stdout, ["No active assignments."]);
  f.stdout.length = 0;
  f.setRows([
    { ...ASSIGNMENT, title: "T", status: "inProgress", issueState: "open" },
    {
      ...ASSIGNMENT,
      issue: 8,
      paused: true,
      title: "U",
      status: "ready",
      issueState: "open",
    },
  ]);
  assert.equal(await f.run(["list"]), 0);
  assert.deepEqual(f.stdout, [
    `${ID}  #7  local-0  unattended  inProgress  since 2026-12-04T10:00:00.000Z`,
    `${ID}  #8  local-0  unattended  ready  paused  since 2026-12-04T10:00:00.000Z`,
  ]);
  assert.deepEqual(f.calls, [
    ["assignments", {}],
    ["assignments", {}],
  ]);
});

test("abandon sends the operator name and no runner, and prints the note", async (t) => {
  const f = await harness(t);
  assert.equal(
    await f.run(["abandon", "--assignment", ID, "--reason", "Wrong issue"]),
    0,
  );
  assert.deepEqual(f.calls, [
    ["abandon", ID, { requester: operatorName(), reason: "Wrong issue" }],
  ]);
  assert.deepEqual(f.stdout, [
    `Abandoned assignment ${ID} for issue #7. The issue is ready again.`,
    "If a runner is still running issue #7, it stops at its next status write. Stop it first to avoid that.",
  ]);
});

test("pause and resume print the assignment", async (t) => {
  const f = await harness(t);
  assert.equal(await f.run(["pause", "--assignment", ID]), 0);
  assert.equal(await f.run(["resume", "--assignment", ID]), 0);
  assert.deepEqual(f.stdout, [
    `Paused assignment ${ID} (issue #7).`,
    `Resumed assignment ${ID} (issue #7).`,
  ]);
  assert.deepEqual(f.calls, [
    ["pause", ID, { requester: operatorName() }],
    ["resume", ID, { requester: operatorName() }],
  ]);
});

test("a missing assignment or reason is an error with the usage", async (t) => {
  const f = await harness(t);
  for (const args of [
    ["abandon", "--reason", "x"],
    ["abandon", "--assignment", ID],
    ["abandon", "--assignment", ID, "--reason", " "],
    ["pause"],
    ["resume", "--assignment"],
    ["pause", "--assignment", ID, "--reason", "x"],
  ]) {
    f.stderr.length = 0;
    assert.equal(await f.run(args), 1, JSON.stringify(args));
    assert.ok(f.stderr.join("\n").includes(USAGE), JSON.stringify(args));
  }
  assert.deepEqual(f.calls, []);
});

test("a conflict from the client exits 1 with its message", async (t) => {
  const f = await harness(t);
  f.fail(
    new ControlPlaneError(
      "conflict",
      "Assignment x is completed.",
      "lifecycle-conflict",
    ),
  );
  assert.equal(await f.run(["pause", "--assignment", ID]), 1);
  assert.deepEqual(f.stderr, ["Assignment x is completed."]);
});

test("labels mode refuses list", async (t) => {
  const f = await harness(t, "labels");
  assert.equal(await f.run(["list"]), 1);
  assert.deepEqual(f.stderr, [
    'patchmill control-plane requires workflow.stateTracking "control-plane".',
  ]);
});
