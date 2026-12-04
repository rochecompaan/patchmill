import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  ControlPlaneError,
  type ControlPlaneClient,
} from "../control-plane/client.ts";
import type {
  IssueRecord,
  StatusWriteRequest,
  StoredStatusChange,
} from "../control-plane/protocol.ts";
import {
  ControlPlaneWorkflowState,
  type OutagePolicy,
} from "./control-plane-workflow.ts";
import { selectTriageCandidates } from "./triage.ts";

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

type Write = { n: number; write: Omit<StatusWriteRequest, "repository"> };

/** An in-memory control plane with revision checks and write IDs. */
class FakeClient implements ControlPlaneClient {
  readonly url = "http://fake";
  issuesById = new Map<number, IssueRecord>();
  history = new Map<number, StoredStatusChange[]>();
  writes: Write[] = [];
  calls: string[] = [];
  next = 1;
  /** Errors thrown by the next calls, in order, before the call runs. */
  failures: ControlPlaneError[] = [];
  /** Errors thrown by setStatus after it has committed. */
  lostResponses = 0;
  signals: (AbortSignal | undefined)[] = [];

  constructor(issues: IssueRecord[]) {
    for (const issue of issues) this.issuesById.set(issue.number, issue);
  }

  private enter(name: string, options?: { signal?: AbortSignal }) {
    this.calls.push(name);
    this.signals.push(options?.signal);
    const failure = this.failures.shift();
    if (failure) throw failure;
  }

  private get(n: number): IssueRecord {
    const issue = this.issuesById.get(n);
    if (!issue) throw new ControlPlaneError("not-found", "Unknown issue.");
    return structuredClone(issue);
  }

  async health() {}
  async issues(
    _filter?: { state: "open" | "all" },
    options?: { signal?: AbortSignal },
  ) {
    this.enter("issues", options);
    return {
      issues: [...this.issuesById.values()]
        .filter((i) => i.state === "open")
        .map((i) => structuredClone(i)),
      syncedAt: null,
    };
  }
  async issue(n: number, options?: { signal?: AbortSignal }) {
    this.enter(`issue:${n}`, options);
    return this.get(n);
  }
  async syncIssue(n: number, options?: { signal?: AbortSignal }) {
    this.enter(`sync:${n}`, options);
    return this.get(n);
  }
  async statusHistory(n: number, options?: { signal?: AbortSignal }) {
    this.enter(`history:${n}`, options);
    return this.history.get(n) ?? [];
  }
  async setStatus(
    n: number,
    write: Omit<StatusWriteRequest, "repository">,
    options?: { signal?: AbortSignal },
  ) {
    this.enter(`setStatus:${n}`, options);
    this.writes.push({ n, write: structuredClone(write) });
    const issue = this.get(n);
    const changes = this.history.get(n) ?? [];
    const latest = changes.at(-1);
    if (latest && latest.writeId === write.writeId)
      return { revision: latest.revision };
    if (issue.revision !== write.ifRevision)
      throw new ControlPlaneError(
        "conflict",
        "Control plane: changed",
        "revision-conflict",
      );
    const revision = String(this.next++);
    changes.push({
      at: "2026-12-04T10:00:00.000Z",
      ...write.change,
      revision,
      writeId: write.writeId,
    });
    this.history.set(n, changes);
    this.issuesById.set(n, {
      ...issue,
      status: write.change.status,
      statusSince: "2026-12-04T10:00:00.000Z",
      revision,
      questionUrls: [
        ...issue.questionUrls,
        ...(write.change.questionUrl ? [write.change.questionUrl] : []),
      ],
    });
    if (this.lostResponses > 0) {
      this.lostResponses--;
      throw new ControlPlaneError("transport", "lost response");
    }
    return { revision };
  }
}

function fakeHost(order: string[] = [], fail = false) {
  let count = 0;
  return {
    comments: () => count,
    host: {
      commentIssue: async (n: number) => {
        order.push(`comment:${n}`);
        count++;
        if (fail) throw new Error("no network");
        return `https://github.com/o/r/issues/${n}#issuecomment-${count}`;
      },
    },
  };
}

function backend(
  client: FakeClient,
  options: {
    outages?: OutagePolicy;
    host?: ReturnType<typeof fakeHost>["host"];
    writePrefix?: string;
  } = {},
) {
  let ids = 0;
  return new ControlPlaneWorkflowState({
    client,
    host: options.host ?? fakeHost().host,
    outages: options.outages ?? { kind: "fail" },
    newWriteId: () => `${options.writePrefix ?? "write"}-${++ids}`,
  });
}

function waitPolicy(controller = new AbortController()) {
  const delays: number[] = [];
  const policy: OutagePolicy = {
    kind: "wait",
    signal: controller.signal,
    sleep: async (ms, signal) => {
      delays.push(ms);
      if (signal.aborted) throw signal.reason;
    },
    random: () => 1,
  };
  return { policy, delays, controller };
}

const transport = () => new ControlPlaneError("transport", "down");

test("openIssues maps status, statusSince, and fromPatchmill from questionUrls", async () => {
  const client = new FakeClient([
    record(1, {
      status: "needsInfo",
      statusSince: "2026-12-02T00:00:00Z",
      revision: "4",
      questionUrls: ["https://q/1"],
      comments: [
        {
          author: "bot",
          body: "Q?",
          createdAt: "2026-12-02T00:00:00Z",
          url: "https://q/1",
        },
        {
          author: "alice",
          body: "A",
          createdAt: "2026-12-03T00:00:00Z",
          url: "https://c/2",
        },
      ],
    }),
    record(2, { state: "closed" }),
  ]);
  const issues = await backend(client).openIssues();
  assert.equal(issues.length, 1);
  const [first] = issues;
  assert.equal(first!.status, "needsInfo");
  assert.equal(first!.statusSince, "2026-12-02T00:00:00Z");
  assert.deepEqual(
    first!.comments.map((c) => c.fromPatchmill),
    [true, false],
  );
  assert.equal("revision" in first!, false);
  assert.equal("questionUrls" in first!, false);
});

test("issue(n) returns a closed issue", async () => {
  const client = new FakeClient([record(2, { state: "closed" })]);
  assert.equal((await backend(client).issue(2)).state, "closed");
});

test("setStatus posts the question through the Host before the status", async () => {
  const client = new FakeClient([record(1)]);
  const order: string[] = [];
  const { host } = fakeHost(order);
  const state = backend(client, { host });
  await state.issue(1);
  const originalSet = client.setStatus.bind(client);
  client.setStatus = async (n, write, options) => {
    order.push(`setStatus:${n}`);
    return originalSet(n, write, options);
  };
  assert.deepEqual(
    await state.setStatus(1, { status: "needsInfo", question: "Which one?" }),
    [],
  );
  assert.deepEqual(order, ["comment:1", "setStatus:1"]);
  assert.equal(
    client.writes[0]!.write.change.questionUrl,
    "https://github.com/o/r/issues/1#issuecomment-1",
  );
  assert.equal("question" in client.writes[0]!.write.change, false);
});

test("a failed question post rejects and records no status", async () => {
  const client = new FakeClient([record(1)]);
  const state = backend(client, { host: fakeHost([], true).host });
  await assert.rejects(
    state.setStatus(1, { status: "needsInfo", question: "Q?" }),
    /Comment failed/,
  );
  assert.equal(client.writes.length, 0);
});

test("setStatus sends the remembered revision and remembers the new one", async () => {
  const client = new FakeClient([record(1, { revision: "0" })]);
  const state = backend(client);
  await state.openIssues();
  await state.setStatus(1, { status: "inProgress", runId: "r1" });
  await state.setStatus(1, { status: "done", summary: "Done" });
  assert.deepEqual(
    client.writes.map((w) => w.write.ifRevision),
    ["0", "1"],
  );
  assert.deepEqual(client.writes[1]!.write.change, {
    status: "done",
    summary: "Done",
  });
  assert.equal(client.calls.filter((c) => c.startsWith("issue")).length, 1);
});

test("setStatus reads an unread issue first", async () => {
  const client = new FakeClient([record(3, { revision: "0" })]);
  await backend(client).setStatus(3, { status: "ready" });
  assert.deepEqual(client.calls, ["issue:3", "setStatus:3"]);
  assert.equal(client.writes[0]!.write.ifRevision, "0");
});

test('a conflict rejects with "Status update failed: issue #N changed since Patchmill read it."', async () => {
  const client = new FakeClient([record(1)]);
  const state = backend(client);
  await state.issue(1);
  client.issuesById.set(1, record(1, { revision: "9" }));
  await assert.rejects(
    state.setStatus(1, { status: "ready" }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.startsWith(
        "Status update failed: issue #1 changed since Patchmill read it.",
      ),
  );
});

test("separate instances do not share revisions", async () => {
  const client = new FakeClient([record(1)]);
  const first = backend(client);
  const second = backend(client, { writePrefix: "other" });
  await first.issue(1);
  await second.issue(1);
  await first.setStatus(1, { status: "ready" });
  await assert.rejects(
    second.setStatus(1, { status: "unsuitable" }),
    /changed since Patchmill read it/,
  );
});

test("sync(n) calls syncIssue and remembers its revision", async () => {
  const client = new FakeClient([record(1, { revision: "0" })]);
  const state = backend(client);
  client.issuesById.set(1, record(1, { revision: "5" }));
  client.next = 6;
  client.history.set(1, [
    {
      at: "x",
      status: "ready",
      revision: "5",
      writeId: "old",
    },
  ]);
  await state.sync(1);
  await state.setStatus(1, { status: "inProgress" });
  assert.deepEqual(client.calls, ["sync:1", "setStatus:1"]);
  assert.equal(client.writes[0]!.write.ifRevision, "5");
});

test("sync() makes no call", async () => {
  const client = new FakeClient([]);
  await backend(client).sync();
  assert.deepEqual(client.calls, []);
});

test("wait: a transport error is retried until the client answers", async () => {
  const client = new FakeClient([record(1)]);
  client.failures = Array.from({ length: 7 }, transport);
  client.failures[2] = new ControlPlaneError("unavailable", "busy");
  const { policy, delays, controller } = waitPolicy();
  const issues = await backend(client, { outages: policy }).openIssues();
  assert.equal(issues.length, 1);
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.ok(client.signals.every((signal) => signal === controller.signal));
});

test("wait: delays are scaled by the random source", async () => {
  const client = new FakeClient([record(1)]);
  client.failures = [transport(), transport()];
  const delays: number[] = [];
  const controller = new AbortController();
  await backend(client, {
    outages: {
      kind: "wait",
      signal: controller.signal,
      sleep: async (ms) => {
        delays.push(ms);
      },
      random: () => 0,
    },
  }).issue(1);
  assert.deepEqual(delays, [500, 1000]);
});

test("wait: an abort stops the retries and rejects", async () => {
  const client = new FakeClient([record(1)]);
  client.failures = Array.from({ length: 100 }, transport);
  const controller = new AbortController();
  const reason = new Error("run stopped");
  let sleeps = 0;
  const state = backend(client, {
    outages: {
      kind: "wait",
      signal: controller.signal,
      sleep: async (_ms, signal) => {
        sleeps++;
        if (sleeps === 3) controller.abort(reason);
        if (signal.aborted) throw signal.reason;
      },
      random: () => 1,
    },
  });
  await assert.rejects(state.issue(1), (error: unknown) => error === reason);
  assert.equal(sleeps, 3);
});

test("wait: an already aborted signal rejects before any call", async () => {
  const client = new FakeClient([record(1)]);
  const controller = new AbortController();
  const reason = new Error("gone");
  controller.abort(reason);
  const { policy } = waitPolicy(controller);
  await assert.rejects(
    backend(client, { outages: policy }).issue(1),
    (error: unknown) => error === reason,
  );
  assert.deepEqual(client.calls, []);
});

test("wait: a conflict is not retried", async () => {
  const client = new FakeClient([record(1)]);
  const { policy, delays } = waitPolicy();
  const state = backend(client, { outages: policy });
  await state.issue(1);
  client.issuesById.set(1, record(1, { revision: "9" }));
  await assert.rejects(
    state.setStatus(1, { status: "ready" }),
    /changed since Patchmill read it/,
  );
  assert.deepEqual(delays, []);
  assert.equal(client.writes.length, 1);
});

test("wait: a retried status write reuses its write ID", async () => {
  const client = new FakeClient([record(1)]);
  client.lostResponses = 1;
  const { policy, delays } = waitPolicy();
  const host = fakeHost();
  const state = backend(client, { outages: policy, host: host.host });
  await state.issue(1);
  await state.setStatus(1, { status: "needsInfo", question: "Q?" });
  assert.equal(host.comments(), 1);
  assert.deepEqual(
    client.writes.map((w) => w.write.writeId),
    ["write-1", "write-1"],
  );
  assert.equal(client.history.get(1)!.length, 1);
  assert.equal(delays.length, 1);
  await state.setStatus(1, { status: "ready" });
  assert.equal(client.writes[2]!.write.ifRevision, "1");
  assert.equal(client.writes[2]!.write.writeId, "write-2");
});

test("fail: a transport or unavailable error rejects at once", async () => {
  for (const error of [
    transport(),
    new ControlPlaneError("unavailable", "busy"),
  ]) {
    const client = new FakeClient([record(1)]);
    client.failures = [error];
    await assert.rejects(backend(client).issue(1), (e: unknown) => e === error);
    assert.equal(client.calls.length, 1);
  }
});

test("writes no files", async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-wf-"));
  const cwd = process.cwd();
  t.after(async () => {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  const client = new FakeClient([record(1), record(2)]);
  const state = backend(client);
  await state.sync();
  await state.sync(1);
  await state.openIssues();
  await state.issue(2);
  await state.setStatus(1, { status: "needsInfo", question: "Q?" });
  await state.setStatus(2, { status: "ready" });
  assert.deepEqual(await readdir(dir), []);
});

test("selectTriageCandidates reads this backend", async () => {
  const question = {
    author: "patchmill-bot",
    body: "Which one?",
    createdAt: "2026-12-02T00:00:00Z",
    url: "https://github.com/o/r/issues/1#issuecomment-1",
  };
  const client = new FakeClient([
    record(1, {
      status: "needsInfo",
      statusSince: "2026-12-01T12:00:00Z",
      questionUrls: [question.url],
      comments: [
        question,
        {
          author: "owner",
          body: "This one.",
          createdAt: "2026-12-03T00:00:00Z",
          url: "https://github.com/o/r/issues/1#issuecomment-2",
        },
      ],
    }),
    record(2, {
      status: "needsInfo",
      statusSince: "2026-12-01T12:00:00Z",
      questionUrls: ["https://github.com/o/r/issues/2#issuecomment-3"],
      comments: [
        {
          ...question,
          author: "owner",
          url: "https://github.com/o/r/issues/2#issuecomment-3",
        },
      ],
    }),
  ]);
  const candidates = selectTriageCandidates(
    await backend(client).openIssues(),
    ["owner"],
  );
  assert.deepEqual(
    candidates.map((issue) => issue.number),
    [1],
  );
});
