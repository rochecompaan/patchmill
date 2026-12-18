import assert from "node:assert/strict";
import { test } from "node:test";
import { createApi, ApiRequestError, newRequestId } from "../../web/api.js";
import { createPageController } from "../../web/controller.js";
import type { PageState } from "../../web/controller.js";
import { createSampleRunDataSource } from "./sample-data.ts";
import type {
  BoardResponse,
  IssueResponse,
  IssueUpdate,
  WaitingIssue,
} from "./api-types.ts";
test("browser client uses only same-origin GET routes and handles 401 before JSON", async () => {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const api = createApi(async (input, init) => {
    requests.push({ url: String(input), init });
    return new Response("{}", { status: 200 });
  });
  await api.board();
  await api.issue(227);
  assert.deepEqual(
    requests.map((r) => r.url),
    ["/api/board", "/api/issues/227"],
  );
  requests.forEach((r) => {
    assert.equal(r.init?.method, "GET");
    assert.equal(r.init?.credentials, "same-origin");
  });
  const denied = createApi(
    async () => new Response("<p>Open the link</p>", { status: 401 }),
  );
  await assert.rejects(
    denied.board(),
    (e) => e instanceof ApiRequestError && e.status === 401,
  );
  for (const status of [404, 500])
    await assert.rejects(
      createApi(async () => new Response("error", { status })).issue(227),
      (e) => e instanceof ApiRequestError && e.status === status,
    );
  await assert.rejects(api.issue(0));
});

test("request IDs work without randomUUID, as on a plain-HTTP host", () => {
  // Browsers give randomUUID only to secure contexts (HTTPS or localhost).
  const insecure = {
    getRandomValues: (array: Uint8Array<ArrayBuffer>) =>
      globalThis.crypto.getRandomValues(array),
  };
  const ids = new Set(Array.from({ length: 50 }, () => newRequestId(insecure)));
  assert.equal(ids.size, 50);
  for (const id of ids)
    assert.match(
      id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  // A secure context keeps using randomUUID.
  assert.equal(
    newRequestId({ ...insecure, randomUUID: () => "from-random-uuid" }),
    "from-random-uuid",
  );
});

test("api.attending posts attendance with clientId, connectionId, seq, and optional keepalive", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const api = createApi(async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ accepted: true }), { status: 202 });
  });
  assert.equal(
    await api.attending(523, "client-1", "conn-1", true, 1, false),
    true,
  );
  assert.equal(
    await api.attending(523, "client-1", "conn-1", false, 2, true),
    true,
  );
  assert.equal(calls[0]!.url, "/api/issues/523/attending");
  assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), {
    clientId: "client-1",
    connectionId: "conn-1",
    attending: true,
    seq: 1,
  });
  assert.equal(calls[0]!.init?.keepalive, undefined);
  assert.equal(calls[1]!.init?.keepalive, true);
});

test("controller owns one EventSource slot across board, sample, 404, unavailable, terminal completion, reload queuing, and stream connectionId", async () => {
  const sample = await createSampleRunDataSource().snapshot();
  const boardResponse: BoardResponse = {
    schemaVersion: 1,
    source: "live",
    repository: sample.repository,
    syncedAt: sample.syncedAt,
    issues: sample.issues,
  };
  const liveIssue: IssueResponse = {
    schemaVersion: 1,
    source: "live",
    repository: sample.repository,
    syncedAt: sample.syncedAt,
    issue: {
      ...sample.details["298"]!,
      run: {
        outcome: "active",
        reason: null,
        startedAt: "2026-12-14T10:00:00Z",
        activeSince: "2026-12-14T10:00:00Z",
        finishedAt: null,
      },
      session: null,
    },
  };
  const sampleIssue: IssueResponse = {
    ...liveIssue,
    source: "sample",
  };

  type MockSocket = {
    url: string;
    readyState: number;
    closed: boolean;
    handlers: Map<string, (e: { data?: string }) => void>;
  };
  const sockets: MockSocket[] = [];
  const activeSockets = () => sockets.filter((s) => !s.closed);
  const states: PageState[] = [];
  const waitsReceived: (readonly WaitingIssue[])[] = [];
  const notifiesReceived: number[] = [];
  const streamOpens: { issue: number; connectionId: string }[] = [];

  let issueMode: "live" | "sample" | "404" = "live";
  let boardGate: (() => void) | null = null;
  let boardFetches = 0;
  const scheduled: { ms: number; fn: () => void; cancelled: boolean }[] = [];

  const controller = createPageController({
    api: {
      board: async () => {
        boardFetches++;
        if (boardFetches === 1) {
          await new Promise<void>((resolve) => {
            boardGate = resolve;
          });
        }
        return boardResponse;
      },
      issue: async () => {
        if (issueMode === "404") throw new ApiRequestError(404);
        return issueMode === "sample" ? sampleIssue : liveIssue;
      },
      session: async () => ({ ok: true, duplicate: false }),
      typing: async () => true,
      attending: async () => true,
    },
    events: (url) => {
      // Never allow two overlapping streams at once.
      assert.equal(activeSockets().length, 0, `overlapping stream on ${url}`);
      const socket: MockSocket = {
        url,
        readyState: 1,
        closed: false,
        handlers: new Map(),
      };
      sockets.push(socket);
      return {
        get readyState() {
          return socket.readyState;
        },
        close: () => {
          socket.closed = true;
        },
        addEventListener: (name, fn) => {
          socket.handlers.set(name, fn);
        },
      };
    },
    clientId: () => "client-abc",
    onState: (s) => states.push(s),
    onStreamOpen: (issue, connectionId) =>
      streamOpens.push({ issue, connectionId }),
    onWaits: (issues) => waitsReceived.push(issues),
    onNotify: (event) => notifiesReceived.push(event.issue),
    visible: () => true,
    clock: {
      after: (ms, fn) => {
        const entry = { ms, fn, cancelled: false };
        scheduled.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    },
  });

  // 1. Mid-fetch reload() queues a follow-up board load without dropping it.
  const navBoard = controller.navigate({ view: "board" });
  await new Promise((r) => setImmediate(r));
  controller.reload();
  boardGate!();
  await navBoard;
  await new Promise((r) => setImmediate(r));
  assert.equal(boardFetches, 2);
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");

  // 2. Direct --sample issue link uses /api/events and delivers waits/notify.
  issueMode = "sample";
  await controller.navigate({ view: "issue", number: 298, artifactId: null });
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");
  activeSockets()[0]!.handlers.get("waits")!({
    data: JSON.stringify({
      kind: "waits",
      issues: [
        {
          issue: 523,
          title: "Sample",
          since: "2026-12-14T10:00:00Z",
          wait: {
            id: "r1:question:1",
            kind: "question",
            reason: "Question",
            startedAt: "2026-12-14T10:00:00Z",
            terminalOnly: false,
          },
          waits: [
            {
              id: "r1:question:1",
              kind: "question",
              reason: "Question",
              startedAt: "2026-12-14T10:00:00Z",
              terminalOnly: false,
            },
          ],
        },
      ],
    }),
  });
  assert.equal(waitsReceived.at(-1)?.[0]?.issue, 523);

  // 3. Stale 404 link shows not-found and falls back to /api/events.
  issueMode = "404";
  await controller.navigate({ view: "issue", number: 999, artifactId: null });
  assert.equal(states.at(-1)?.status, "not-found");
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");

  // 4. Live issue uses /api/issues/:n/events?client=... and fires onStreamOpen on initial + reconnect.
  issueMode = "live";
  await controller.navigate({ view: "issue", number: 298, artifactId: null });
  assert.equal(activeSockets().length, 1);
  assert.equal(
    activeSockets()[0]!.url,
    "/api/issues/298/events?client=client-abc",
  );
  activeSockets()[0]!.handlers.get("stream")!({
    data: JSON.stringify({ kind: "stream", connectionId: "conn-1" }),
  });
  activeSockets()[0]!.handlers.get("stream")!({
    data: JSON.stringify({ kind: "stream", connectionId: "conn-2" }),
  });
  assert.deepEqual(streamOpens, [
    { issue: 298, connectionId: "conn-1" },
    { issue: 298, connectionId: "conn-2" },
  ]);

  // 5. `unavailable` switches slot to /api/events where waits & notify continue.
  activeSockets()[0]!.handlers.get("unavailable")!({
    data: JSON.stringify({
      id: "u-1",
      kind: "unavailable",
    } satisfies IssueUpdate),
  });
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");
  activeSockets()[0]!.handlers.get("notify")!({
    data: JSON.stringify({
      kind: "notify",
      issue: 523,
      title: "After unavailable",
      wait: {
        id: "r1:question:1",
        kind: "question",
        reason: "Question",
        startedAt: "2026-12-14T10:00:00Z",
        terminalOnly: false,
      },
    }),
  });
  assert.deepEqual(notifiesReceived, [523]);

  // 6. Terminal-run completion refetch returning 404 preserves the rendered final view and switches to /api/events.
  issueMode = "live";
  await controller.navigate({ view: "issue", number: 298, artifactId: null });
  const issueSocket = activeSockets()[0]!;
  issueMode = "404";
  const { thread: _thread, ...completedHeader } = {
    ...liveIssue.issue,
    run: { ...liveIssue.issue.run!, outcome: "completed" as const },
  };
  issueSocket.handlers.get("header")!({
    data: JSON.stringify({
      id: "h-done",
      kind: "header",
      header: completedHeader,
      syncedAt: null,
    } satisfies IssueUpdate),
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(states.at(-1)?.status, "ready");
  assert.equal(states.at(-1)?.issue?.issue.run?.outcome, "completed");
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");

  // 7. Terminal issue-stream error keeps /api/events active even when issue HTTP refetch succeeds.
  issueMode = "live";
  await controller.navigate({ view: "issue", number: 298, artifactId: null });
  const failingSocket = activeSockets()[0]!;
  assert.equal(failingSocket.url, "/api/issues/298/events?client=client-abc");
  failingSocket.readyState = 2;
  failingSocket.handlers.get("error")!({});
  await new Promise((r) => setImmediate(r));
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");

  // 8. Terminal /api/events error schedules a single-slot reconnect with backoff.
  const failingBoardSocket = activeSockets()[0]!;
  failingBoardSocket.readyState = 2;
  failingBoardSocket.handlers.get("error")!({});
  assert.equal(activeSockets().length, 0);
  const retryEntry = scheduled.findLast((e) => !e.cancelled && e.ms === 3000);
  assert.ok(retryEntry);
  retryEntry.fn();
  assert.equal(activeSockets().length, 1);
  assert.equal(activeSockets()[0]!.url, "/api/events");

  controller.dispose();
  assert.equal(activeSockets().length, 0);
});
