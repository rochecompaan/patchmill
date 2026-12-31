import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import { ControlPlaneWorkflowState } from "../../../kernel/control-plane-workflow.ts";
import { acquireLock } from "../../../kernel/lock.ts";
import { stateDir, StateStore } from "../../../state/store.ts";
import {
  FakeClient,
  record,
} from "../../../../test-support/fake-control-plane-client.ts";
import {
  fakeGhIssues,
  type FakeGhIssue,
} from "../../../../test-support/fake-gh-issues.ts";
import { main } from "./main.ts";

const CATALOG = [
  "agent-ready",
  "in-progress",
  "needs-info",
  "agent-done",
  "agent-unsuitable",
  "require-spec-approval",
  "skip-spec-approval",
  "require-plan-approval",
  "skip-plan-approval",
  "include-system-design-page",
];

async function harness(
  t: TestContext,
  mode: "labels" | "local" | "control-plane",
  issues: FakeGhIssue[] = [{ number: 9, title: "Add login", labels: [] }],
) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-status-set-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ workflow: { stateTracking: mode } }),
  );
  const gh = fakeGhIssues(issues, [...CATALOG]);
  const fake = new FakeClient([record(9)]);
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    root,
    gh,
    fake,
    stdout,
    stderr,
    run(args: string[]) {
      stdout.length = 0;
      stderr.length = 0;
      return main(["set", ...args], {
        repoRoot: root,
        runner: gh.runner,
        output: {
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
        ...(mode === "control-plane"
          ? {
              createWorkflowState: ({ host }) =>
                new ControlPlaneWorkflowState({
                  client: fake,
                  host,
                  outages: { kind: "fail" },
                }),
            }
          : {}),
      });
    },
  };
}

const writes = (calls: { args: string[] }[]) =>
  calls.filter(
    ({ args }) =>
      args[0] === "label" ||
      (args[0] === "issue" && args[1] === "edit") ||
      args.includes("POST"),
  );

test("set records a Status change in local mode", async (t) => {
  const h = await harness(t, "local");
  assert.equal(
    await h.run(["--issue", "9", "ready", "--summary", "Back to queue"]),
    0,
  );
  assert.deepEqual(h.stdout, ["Issue #9: Untriaged -> Ready."]);
  assert.deepEqual(h.stderr, []);
  const changes = await new StateStore(stateDir(h.root)).readStatus(9);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]!.status, "ready");
  assert.equal(changes[0]!.summary, "Back to queue");
  assert.deepEqual(writes(h.gh.calls), []);
  assert.equal(await h.run(["needsInfo", "--issue", "9"]), 0);
  assert.deepEqual(h.stdout, ["Issue #9: Ready -> Needs Info."]);
});

test("set records labels in labels mode", async (t) => {
  const h = await harness(t, "labels", [
    { number: 9, title: "Add login", labels: ["in-progress", "bug"] },
  ]);
  assert.equal(
    await h.run(["--summary", "Back to queue", "ready", "--issue", "9"]),
    0,
  );
  assert.deepEqual(h.stdout, ["Issue #9: In Progress -> Ready."]);
  assert.deepEqual(h.stderr, []);
  const edits = h.gh.calls.filter(({ args }) => args[1] === "edit");
  assert.deepEqual(
    edits.map(({ args }) => args),
    [
      [
        "issue",
        "edit",
        "9",
        "--add-label",
        "agent-ready",
        "--remove-label",
        "in-progress,needs-info,agent-done,agent-unsuitable",
      ],
    ],
  );
  assert.deepEqual(h.gh.issues[0]!.labels, ["bug", "agent-ready"]);
  const comments = h.gh.calls.filter(({ args }) => args.includes("POST"));
  assert.equal(comments.length, 1);
  assert.deepEqual(comments[0]!.args, [
    "api",
    "--method",
    "POST",
    "repos/{owner}/{repo}/issues/9/comments",
    "--input",
    "-",
  ]);
  const body = (JSON.parse(comments[0]!.stdin!) as { body: string }).body;
  assert.match(body, /Back to queue/);
});

// Text that looks like an option needs the --summary=TEXT form.
test("set records a literal summary with --summary=TEXT", async (t) => {
  const h = await harness(t, "local");
  assert.equal(
    await h.run(["--issue", "9", "ready", "--summary=--- -h = done"]),
    0,
  );
  const changes = await new StateStore(stateDir(h.root)).readStatus(9);
  assert.equal(changes.at(-1)!.summary, "--- -h = done");
});

// The status was recorded, so a script must not retry the label change.
test("set reports a comment failure as a warning", async (t) => {
  const h = await harness(t, "labels");
  h.gh.failures.add("comment");
  assert.equal(await h.run(["--issue", "9", "done", "--summary", "Merged"]), 0);
  assert.deepEqual(h.stdout, ["Issue #9: Untriaged -> Done."]);
  assert.equal(h.stderr.length, 1);
  assert.match(h.stderr[0]!, /^Warning: Comment failed:/);
  assert.deepEqual(h.gh.issues[0]!.labels, ["agent-done"]);
});

test("set writes through the control plane", async (t) => {
  const h = await harness(t, "control-plane");
  assert.equal(await h.run(["--issue", "9", "done"]), 0);
  assert.deepEqual(h.stdout, ["Issue #9: Untriaged -> Done."]);
  assert.equal(h.fake.writes.length, 1);
  assert.equal(h.fake.writes[0]!.n, 9);
  assert.equal(h.fake.writes[0]!.write.change.status, "done");
  assert.equal(h.fake.writes[0]!.write.change.summary, undefined);
});

// A lost response may hide a committed write; "no change" would mislead.
test("set reports a lost control-plane response as not confirmed", async (t) => {
  const h = await harness(t, "control-plane");
  h.fake.lostResponses = 1;
  assert.equal(await h.run(["--issue", "9", "done"]), 1);
  assert.deepEqual(h.stdout, []);
  assert.equal(h.stderr.length, 1);
  assert.match(h.stderr[0]!, /^Issue #9: status change not confirmed:/);
  assert.equal(h.fake.history.get(9)!.at(-1)!.status, "done");
});

test("set fails when the issue cannot be read", async (t) => {
  const h = await harness(t, "control-plane");
  h.fake.issuesById.delete(9);
  assert.equal(await h.run(["--issue", "9", "done"]), 1);
  assert.equal(h.stderr.length, 1);
  assert.match(h.stderr[0]!, /^Issue #9: status not recorded:/);
  assert.deepEqual(h.fake.writes, []);
});

test("set rejects bad arguments", async (t) => {
  const h = await harness(t, "labels");
  for (const args of [
    ["--issue", "9"],
    ["--issue", "9", "Ready"],
    ["--issue", "9", "ready", "done"],
    ["--issue", "9", "ready", "--summary", "  "],
    ["--issue", "9", "ready", "--summary"],
    ["--issue", "9", "ready", "--summary", "--force"],
    ["--issue", "9", "ready", "--summary", "-h"],
    ["--issue", "9", "ready", "--summary="],
    ["--issue", "9", "--summary", "--issue", "ready"],
    ["--issue", "9", "--issue", "9", "ready"],
    ["--issue", "9", "ready", "--summary", "a", "--summary", "b"],
    ["--issue", "9", "ready", "--force"],
    ["--issue", "0", "ready"],
    ["ready"],
  ]) {
    assert.equal(await h.run(args), 1, args.join(" "));
    assert.match(
      h.stderr.join("\n"),
      /Usage: patchmill status set/,
      args.join(" "),
    );
    assert.deepEqual(h.stdout, []);
  }
  await h.run(["--issue", "9", "Ready"]);
  assert.match(h.stderr[0]!, /inProgress, needsInfo, ready, done, unsuitable/);
  assert.deepEqual(h.gh.calls, []);
  assert.equal(await h.run(["--help"]), 0);
  assert.match(h.stdout.join("\n"), /Usage: patchmill status set/);
});

// A workflow step calls set while the engine holds the issue lock.
test("set does not take the issue lock", async (t) => {
  const h = await harness(t, "local");
  const lock = await acquireLock(
    join(h.root, ".patchmill", "runs", "issue-9", "lock"),
  );
  t.after(() => lock.release());
  assert.equal(await h.run(["--issue", "9", "ready"]), 0);
});

test("set refuses a pull request number in labels mode", async (t) => {
  const url = "https://github.com/owner/repo/pull/9";
  const h = await harness(t, "labels", [
    { number: 9, title: "A pull request", labels: [], url },
  ]);
  assert.equal(await h.run(["--issue", "9", "ready", "--summary", "x"]), 1);
  assert.deepEqual(h.stderr, [
    `Issue #9: status not recorded: #9 is not an issue (${url}).`,
  ]);
  assert.deepEqual(writes(h.gh.calls), []);
});

test("set refuses a stored pull request row in control-plane mode", async (t) => {
  for (const url of ["https://forgejo.example/owner/repo/pulls/9", ""]) {
    const h = await harness(t, "control-plane");
    h.fake.issuesById.set(9, record(9, { url }));
    assert.equal(await h.run(["--issue", "9", "ready"]), 1);
    assert.deepEqual(h.stderr, [
      `Issue #9: status not recorded: #9 is not an issue (${url}).`,
    ]);
    assert.deepEqual(h.fake.writes, []);
  }
});
