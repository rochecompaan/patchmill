import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { startWebFixture } from "../../test-support/web-fixture.ts";
import { createSampleRunDataSource } from "./sample-data.ts";
import { createIssueFeed } from "./issue-feed.ts";
import { createPresence } from "./presence.ts";
import { createStaticWaitFeed } from "./wait-feed.ts";
import { feedClock } from "../../test-support/feed-clock.ts";
import type {
  BoardEvent,
  IssueResponse,
  IssueUpdate,
  WaitingIssue,
} from "./api-types.ts";

async function stream(origin: string, cookie: string, id?: string) {
  const controller = new AbortController();
  const response = await fetch(origin + "/api/issues/298/events", {
    headers: { Cookie: cookie, ...(id ? { "Last-Event-ID": id } : {}) },
    signal: controller.signal,
  });
  const reader = response.body!.getReader();
  let buffer = "";
  return {
    response,
    close: () => controller.abort(),
    async next() {
      while (!buffer.includes("\n\n")) {
        const { value, done } = await reader.read();
        if (done) return null;
        buffer += new TextDecoder().decode(value);
      }
      const end = buffer.indexOf("\n\n"),
        frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return frame;
    },
  };
}
test("events reject unauthorized, invalid, absent issues and HEAD without subscribing", async (t) => {
  const f = await startWebFixture(t);
  for (const [path, status] of [
    ["/api/issues/298/events", 401],
    ["/api/issues/0/events", 400],
    ["/api/issues/999999/events", 404],
  ] as const) {
    const r = await f.request(path, status === 401 ? {} : { cookie: f.cookie });
    assert.equal(r.status, status);
  }
  const head = await f.request("/api/issues/298/events", {
    cookie: f.cookie,
    method: "HEAD",
  });
  assert.equal(head.status, 405);
  assert.equal(head.headers.allow, "GET");
});
test("events frame updates, keep alive, unsubscribe on disconnect, and close on shutdown", async (t) => {
  const sample = createSampleRunDataSource();
  let unsubscribed = 0;
  const f = await startWebFixture(t, {
    keepAliveMs: 20,
    source: {
      snapshot: sample.snapshot,
      subscribe: (selection, listener) => {
        assert.equal(selection.lastEventId, null);
        sample.subscribe(selection, listener);
        return () => {
          unsubscribed++;
        };
      },
    },
  });
  const s = await stream(f.origin, f.cookie, "bad");
  assert.equal(s.response.status, 200);
  assert.equal(
    s.response.headers.get("content-type"),
    "text/event-stream; charset=utf-8",
  );
  assert.equal(s.response.headers.get("content-length"), null);
  assert.equal(s.response.headers.get("cache-control"), "no-store");
  assert.match(
    s.response.headers.get("content-security-policy")!,
    /default-src/,
  );
  assert.equal(await s.next(), "retry: 3000");
  assert.match((await s.next())!, /^id: 00000000-1\nevent: reset\ndata: /);
  assert.equal(await s.next(), ": keep-alive");
  s.close();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(unsubscribed, 1);
  const open = await stream(f.origin, f.cookie);
  await open.next();
  await open.next();
  await f.close();
  assert.equal(await open.next(), null);
  assert.equal(unsubscribed, 2);
});
test("Last-Event-ID reconnect receives only missed issue updates", async (t) => {
  const sample = createSampleRunDataSource();
  const snapshot = await sample.snapshot();
  let value: IssueResponse = {
    schemaVersion: 1,
    ...snapshot,
    issue: { ...snapshot.details["298"]!, thread: [] },
  };
  let version = 0;
  const clock = feedClock();
  const feed = createIssueFeed({
    clock,
    epoch: () => "abcdef01",
    warn: () => {},
    fingerprint: async () => String(version),
    project: async () => value,
  });
  const f = await startWebFixture(t, {
    source: { snapshot: sample.snapshot, subscribe: feed.subscribe },
  });
  const s = await stream(f.origin, f.cookie);
  await s.next();
  assert.match((await s.next())!, /event: reset/);
  s.close();
  await new Promise((r) => setTimeout(r, 30));
  value = {
    ...value,
    issue: {
      ...value.issue,
      thread: [{ kind: "progress", id: "a", at: null, text: "missed" }],
    },
  };
  version++;
  const reconnect = await stream(f.origin, f.cookie, "abcdef01-1");
  await reconnect.next();
  const frame = (await reconnect.next())!;
  assert.match(frame, /event: thread/);
  assert.doesNotMatch(frame, /event: reset/);
  const update = JSON.parse(frame.split("data: ")[1]!) as IssueUpdate;
  assert.ok(update.kind === "thread");
  assert.equal(update.entries[0]?.id, "a");
  reconnect.close();
});

test("the event stream writes session updates with their kind", async (t) => {
  const sample = createSampleRunDataSource();
  const f = await startWebFixture(t, {
    source: {
      snapshot: sample.snapshot,
      subscribe: (selection, listener) => {
        sample.subscribe(selection, listener);
        listener({
          id: "00000000-2",
          kind: "session",
          session: {
            id: "s1",
            startedAt: "2026-11-19T10:05:00.000Z",
            state: "idle",
            status: null,
            question: null,
            ended: null,
          },
        });
        listener({
          id: "00000000-3",
          kind: "session-entries",
          entries: [{ id: "web:s1:1", at: null, kind: "progress", text: "x" }],
        });
        return () => {};
      },
    },
  });
  const s = await stream(f.origin, f.cookie);
  await s.next();
  await s.next();
  assert.match((await s.next())!, /^id: 00000000-2\nevent: session\ndata: /);
  assert.match(
    (await s.next())!,
    /^id: 00000000-3\nevent: session-entries\ndata: .*web:s1:1/,
  );
  s.close();
});

test("GET /api/events and multiplexed issue streams deliver waits and notify, and 3 issue tabs share a 6-socket agent", async (t) => {
  const listeners = new Set<(event: BoardEvent) => void>();
  const sampleWait: WaitingIssue = {
    issue: 227,
    title: "PR run-cost report",
    since: "2026-11-14T12:00:00.000Z",
    wait: {
      id: "r:question:1",
      kind: "question",
      reason: "Question",
      startedAt: "2026-11-14T12:00:00.000Z",
      terminalOnly: false,
    },
    waits: [
      {
        id: "r:question:1",
        kind: "question",
        reason: "Question",
        startedAt: "2026-11-14T12:00:00.000Z",
        terminalOnly: false,
      },
    ],
  };
  let closed = false;
  const waitFeed = {
    snapshot: () => [sampleWait],
    subscribe(listener: (event: BoardEvent) => void) {
      listeners.add(listener);
      listener({ kind: "waits", issues: [sampleWait] });
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
    },
  };
  const presence = createPresence({ clock: feedClock() });
  const f = await startWebFixture(t, { presence, waitFeed });

  // 1. GET /api/events streams waits and notify.
  const boardAbort = new AbortController();
  const boardRes = await fetch(f.origin + "/api/events", {
    headers: { Cookie: f.cookie },
    signal: boardAbort.signal,
  });
  assert.equal(boardRes.status, 200);
  const reader = boardRes.body!.getReader();
  let buf = "";
  const nextBoard = async () => {
    while (!buf.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) return null;
      buf += new TextDecoder().decode(value);
    }
    const idx = buf.indexOf("\n\n");
    const frame = buf.slice(0, idx);
    buf = buf.slice(idx + 2);
    return frame;
  };
  assert.equal(await nextBoard(), "retry: 3000");
  const initialWaits = (await nextBoard())!;
  assert.match(initialWaits, /^event: waits\ndata: /);
  assert.match(initialWaits, /"issue":227/);

  // 2. Three open multiplexed issue streams + attendance POST share one 6-socket HTTP agent.
  const agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
  t.after(() => agent.destroy());
  const openIssueSse = (issueNum: number, clientId: string) =>
    new Promise<{
      connectionId: string;
      sawWaits: boolean;
      close: () => void;
    }>((resolve, reject) => {
      const req = http.get(
        `${f.origin}/api/issues/${issueNum}/events?client=${clientId}`,
        { agent, headers: { Cookie: f.cookie } },
        (res) => {
          let sBuf = "";
          let connectionId = "";
          let sawWaits = false;
          res.on("data", (chunk: Buffer) => {
            sBuf += chunk.toString("utf8");
            while (sBuf.includes("\n\n")) {
              const i = sBuf.indexOf("\n\n");
              const frame = sBuf.slice(0, i);
              sBuf = sBuf.slice(i + 2);
              if (frame.startsWith("event: stream\n")) {
                const payload = JSON.parse(
                  frame.slice(frame.indexOf("data: ") + 6),
                ) as { connectionId: string };
                connectionId = payload.connectionId;
              }
              if (frame.startsWith("event: waits\n")) sawWaits = true;
              if (connectionId && sawWaits) {
                resolve({
                  connectionId,
                  sawWaits,
                  close: () => req.destroy(),
                });
              }
            }
          });
        },
      );
      req.on("error", reject);
    });

  const tabs = await Promise.all([
    openIssueSse(227, "client-tab-1111"),
    openIssueSse(298, "client-tab-2222"),
    openIssueSse(282, "client-tab-3333"),
  ]);
  t.after(() => tabs.forEach((tab) => tab.close()));
  assert.ok(tabs.every((tab) => tab.sawWaits && tab.connectionId.length > 0));

  // Attendance POST over the same 6-socket agent succeeds without starvation.
  const postStatus = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      `${f.origin}/api/issues/227/attending`,
      {
        agent,
        method: "POST",
        headers: {
          Cookie: f.cookie,
          Origin: f.origin,
          "Content-Type": "application/json",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode!));
      },
    );
    req.on("error", reject);
    req.end(
      JSON.stringify({
        clientId: "client-tab-1111",
        connectionId: tabs[0]!.connectionId,
        attending: true,
        seq: 1,
      }),
    );
  });
  assert.equal(postStatus, 202);
  assert.equal(presence.isAttending(227), true);

  // Notify event broadcasts to /api/events.
  for (const listener of listeners) {
    listener({
      kind: "notify",
      issue: 227,
      title: "PR run-cost report",
      wait: sampleWait.wait,
    });
  }
  const notifyFrame = (await nextBoard())!;
  assert.match(notifyFrame, /^event: notify\ndata: /);

  boardAbort.abort();
  await f.close();
  assert.equal(closed, true);

  // Control-plane mode (no waitFeed): /api/events streams an empty waits list.
  const fNoFeed = await startWebFixture(t, {
    waitFeed: undefined,
  });
  const emptyAbort = new AbortController();
  const emptyRes = await fetch(fNoFeed.origin + "/api/events", {
    headers: { Cookie: fNoFeed.cookie },
    signal: emptyAbort.signal,
  });
  assert.equal(emptyRes.status, 200);
  const r2 = emptyRes.body!.getReader();
  let b2 = "";
  while (!b2.includes('"issues":[]')) {
    const { value, done } = await r2.read();
    if (done) break;
    b2 += new TextDecoder().decode(value);
  }
  assert.match(b2, /event: waits\ndata: \{"kind":"waits","issues":\[\]\}/);
  emptyAbort.abort();
  assert.equal(createStaticWaitFeed([]).snapshot().length, 0);
});
