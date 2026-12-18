import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import {
  ControlPlaneError,
  type ControlPlaneClient,
  type connectControlPlane,
} from "../../../control-plane/client.ts";
import type {
  IssueRecord,
  StoredStatusChange,
} from "../../../control-plane/protocol.ts";
import type { IssueDependency } from "../../../host/types.ts";
import { main } from "./main.ts";

function record(
  number: number,
  overrides: Partial<IssueRecord> = {},
): IssueRecord {
  return {
    number,
    title: `Issue ${number}`,
    body: "",
    labels: [],
    state: "open",
    url: `https://github.com/o/r/issues/${number}`,
    author: "alice",
    createdAt: "2026-12-01T00:00:00Z",
    comments: [],
    status: "untriaged",
    revision: "0",
    questionUrls: [],
    ...overrides,
  };
}

const ISSUES = [
  record(1, {
    status: "ready",
    statusSince: "2026-12-03T10:00:00Z",
    revision: "1",
  }),
  record(2, {
    status: "needsInfo",
    statusSince: "2026-12-03T11:00:00Z",
    revision: "2",
  }),
  record(3),
  record(4, {
    state: "closed",
    status: "done",
    statusSince: "2026-12-02T09:00:00Z",
    revision: "3",
  }),
];

async function setup(t: TestContext, stateTracking = "control-plane") {
  const root = await mkdtemp(join(tmpdir(), "patchmill-status-cp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ workflow: { stateTracking } }),
  );
  const states: string[] = [];
  let connected = 0;
  const history: StoredStatusChange[] = [
    {
      at: "2026-12-03T10:00:00Z",
      status: "ready",
      summary: "Looks good",
      revision: "1",
      writeId: "w1",
    },
  ];
  const client: ControlPlaneClient = {
    url: "http://cp",
    health: async () => {},
    issues: async (filter) => {
      states.push(filter?.state ?? "open");
      return {
        issues: ISSUES.filter(
          (i) => filter?.state === "all" || i.state === "open",
        ),
        syncedAt: "2026-12-04T10:00:00.000Z",
      };
    },
    issue: async (n) => {
      const found = ISSUES.find((i) => i.number === n);
      if (!found) throw new ControlPlaneError("not-found", "Unknown issue.");
      return found;
    },
    syncIssue: async () => assert.fail("no sync"),
    statusHistory: async () => history,
    setStatus: async () => assert.fail("no write"),
    takeTriageLock: async () => assert.fail("no lock"),
    renewTriageLock: async () => assert.fail("no lock"),
    releaseTriageLock: async () => assert.fail("no lock"),
    forceReleaseTriageLock: async () => assert.fail("no lock"),
  };
  const dependencies: Record<number, IssueDependency[]> = {
    1: [{ repository: "o/r", number: 2, state: "open" }],
  };
  const stdout: string[] = [];
  const stderr: string[] = [];
  const run = (args: string[]) =>
    main(args, {
      repoRoot: root,
      color: false,
      timeZone: "UTC",
      output: {
        stdout: (s) => stdout.push(s),
        stderr: (s) => stderr.push(s),
      },
      host: {
        repository: async () => ({
          owner: "o",
          repo: "r",
          defaultBranch: "main",
        }),
        listIssueDependencies: async (n) => dependencies[n] ?? [],
      },
      connectControlPlane: (() => {
        connected++;
        return client;
      }) as typeof connectControlPlane,
    });
  return {
    client,
    run,
    stdout,
    stderr,
    states,
    connected: () => connected,
  };
}

test("status lists the control plane's issues with a status and their blockers", async (t) => {
  const h = await setup(t);
  assert.equal(await h.run([]), 0);
  assert.deepEqual(h.states, ["open"]);
  assert.equal(h.stdout[0], "Synced up to 4 Dec 2026, 10:00");
  const text = h.stdout.join("\n");
  assert.match(text, /#1 +Issue 1/);
  assert.match(text, /#2 +Issue 2/);
  assert.doesNotMatch(text, /Issue 3/);
  assert.doesNotMatch(text, /Issue 4/);
  assert.match(text, /Blocked by #2 \(Needs Info\)/);
  assert.deepEqual(h.stderr, []);
});

test("status --all asks for all issues", async (t) => {
  const h = await setup(t);
  assert.equal(await h.run(["--all"]), 0);
  assert.deepEqual(h.states, ["all"]);
  assert.match(h.stdout.join("\n"), /#4 +Issue 4/);
});

test("status --issue N prints the status history", async (t) => {
  const h = await setup(t);
  assert.equal(await h.run(["--issue", "1"]), 0);
  const text = h.stdout.join("\n");
  assert.match(text, /^#1 Issue 1/);
  assert.match(text, /Status: Ready/);
  assert.match(text, /Summary: Looks good/);
  assert.match(text, /Blocked by #2 \(Needs Info\)/);
});

test("status --issue N for an unknown issue exits 1", async (t) => {
  const h = await setup(t);
  assert.equal(await h.run(["--issue", "99"]), 1);
  assert.deepEqual(h.stderr, [
    "Issue #99 is not in the control plane's issue copy.",
  ]);
});

test("status --issue N errors name the issue", async (t) => {
  const h = await setup(t);
  h.client.statusHistory = async () => {
    throw new ControlPlaneError("transport", "Control plane unreachable");
  };
  assert.equal(await h.run(["--issue", "3"]), 1);
  assert.deepEqual(h.stderr, ["Issue #3: Control plane unreachable"]);
});

test("status in local state mode never connects to a control plane", async (t) => {
  const h = await setup(t, "local");
  assert.equal(await h.run([]), 0);
  assert.equal(h.connected(), 0);
});
