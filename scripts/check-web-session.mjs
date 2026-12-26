// Real-browser regressions for Web sessions on the issue page:
// CHROMIUM=/path/to/chromium node scripts/check-web-session.mjs
// The server and routes are real. A fake Session hub stands in for Pi.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";

const ISSUE = 298;
const sample = await createSampleRunDataSource().snapshot();
const base = sample.details[String(ISSUE)];
const header = (patch = {}) => ({
  id: "s1",
  startedAt: "2026-11-19T10:05:00.000Z",
  state: "idle",
  status: null,
  question: null,
  ended: null,
  ...patch,
});
let detail = {
  ...base,
  summary: {
    ...base.summary,
    status: "idle",
    live: false,
    pullRequests: [],
  },
  run: {
    startedAt: "2026-11-19T10:00:00Z",
    activeSince: null,
    finishedAt: null,
    outcome: "active",
    reason: null,
  },
  thread: [],
  session: { ...header(), entries: [] },
};
const listeners = new Set();
let sequence = 1;
function push(update) {
  if (update.kind === "session")
    detail = {
      ...detail,
      session: update.session
        ? { ...update.session, entries: detail.session?.entries ?? [] }
        : null,
    };
  else if (update.kind === "session-entries")
    detail = {
      ...detail,
      session: {
        ...detail.session,
        entries: [...detail.session.entries, ...update.entries],
      },
    };
  const full = { ...update, id: `0000000a-${++sequence}` };
  for (const listener of listeners) listener(full);
}
const response = () => ({
  schemaVersion: 1,
  repository: sample.repository,
  source: "live",
  revision: "r" + sequence,
  syncedAt: null,
  sessions: true,
  issue: detail,
});
const posts = [];
const ok = { ok: true, duplicate: false };
const later = (ms, fn) => setTimeout(fn, ms);
/** A stand-in for the Session hub: it emits changes as the real one does. */
const hub = {
  async start(_issue, input) {
    posts.push({ action: "start", ...input });
    push({ kind: "session", session: header({ id: "s2", state: "starting" }) });
    later(300, () =>
      push({
        kind: "session",
        session: header({
          id: "s2",
          state: "ended",
          ended: { reason: "refused", message: "Issue #298 is not open." },
        }),
      }),
    );
    return ok;
  },
  send(_issue, input) {
    posts.push({ action: "messages", ...input });
    // The entry reaches the stream before the route answers.
    push({
      kind: "session-entries",
      entries: [
        {
          id: `web:s1:${posts.length}`,
          at: "2026-11-19T10:06:00Z",
          kind: "message",
          role: "person",
          author: input.author,
          note: null,
          blocks: [
            {
              kind: "paragraph",
              content: [{ kind: "text", text: input.text }],
            },
          ],
        },
      ],
    });
    return ok;
  },
  answer(_issue, input) {
    posts.push({ action: "answers", ...input });
    push({ kind: "session", session: header({ state: "replying" }) });
    return ok;
  },
  stopReply: () => ok,
  pause: () => ok,
  current: () => detail.session,
  subscribe: () => () => {},
  close: async () => {},
};
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  sessions: hub,
  source: {
    snapshot: async () => ({
      ...sample,
      source: "live",
      sessions: true,
      details: { [String(ISSUE)]: detail },
    }),
    subscribe(_selection, listener) {
      listener({
        id: `0000000a-${sequence}`,
        kind: "reset",
        issue: response(),
      });
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
});
const profile = await fs.mkdtemp("/tmp/patchmill-session-chrome-");
const browser = spawn(
  process.env.CHROMIUM ?? "chromium",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const failures = [];
const exceptions = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Chromium startup timed out")),
      15000,
    );
    let output = "";
    browser.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    browser.once("error", reject);
  });
  socket = new WebSocket(endpoint);
  await once(socket, "open", { signal: AbortSignal.timeout(15000) });
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      if (message.error) waiter.reject(Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    }
    if (message.method === "Runtime.exceptionThrown")
      exceptions.push(message.params.exceptionDetails);
  });
  const command = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, { resolve, reject });
      socket.send(
        JSON.stringify({
          id: n,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  const { targetId } = await command("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await command("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const send = (method, params) => command(method, params, sessionId);
  await send("Page.enable");
  await send("Runtime.enable");
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = (expression, ms = 5000) =>
    evaluate(`new Promise((resolve, reject) => {
      const end = Date.now() + ${ms};
      const poll = () => {
        if (${expression}) return resolve(true);
        if (Date.now() > end) return reject(Error(${JSON.stringify("Timed out: " + expression)}));
        setTimeout(poll, 25);
      };
      poll();
    })`);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const enter = async () => {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        ...(type === "keyDown" ? { text: "\r" } : {}),
      });
  };

  await send("Page.navigate", { url: server.url });
  await until(`document.readyState === "complete"`);
  await evaluate(`localStorage.setItem("patchmill-name", "Ada")`);
  // The page reads the saved name when it loads.
  await send("Page.navigate", {
    url: `${server.origin}/?reload=1#/issue/${ISSUE}`,
  });
  await until(`document.querySelector(".web-session")`);

  // Controls of a live idle session.
  check(
    (await evaluate(
      `document.querySelector('.ihead .control [data-action="pause"]')?.getAttribute("aria-label")`,
    )) === "Pause Web session",
    "Pause has the accessible name Pause Web session",
  );
  check(
    (await evaluate(
      `document.querySelector("#composer-input").placeholder`,
    )) === "Message the agent as Ada",
    "an enabled composer names the author",
  );

  // Two quick Enters send one message, and the composer clears after a
  // render that happens before the response.
  await evaluate(`document.querySelector("#composer-input").focus()`);
  await send("Input.insertText", { text: "hello agent" });
  await enter();
  await enter();
  await until(`document.querySelector(".web-session .ev-msg.person")`);
  await sleep(300);
  check(
    posts.filter((p) => p.action === "messages").length === 1,
    `two quick Enters send one message (got ${posts.filter((p) => p.action === "messages").length})`,
  );
  check(
    posts[0]?.author === "Ada" && posts[0]?.text === "hello agent",
    "the message carries the saved name",
  );
  check(
    (await evaluate(`document.querySelector("#composer-input").value`)) === "",
    "the composer clears after the message is sent",
  );
  check(
    (
      await evaluate(
        `document.querySelector(".web-session .ev-msg.person")?.textContent ?? ""`,
      )
    ).includes("Ada"),
    "the message shows its author",
  );

  // A question renders as a card; answering keeps focus on the page.
  push({
    kind: "session",
    session: header({
      state: "question",
      question: {
        id: "d1",
        method: "select",
        title: "Approve the spec?",
        message: "Line one\nLine two <b>not bold</b>",
        options: ["Approve", "Request changes"],
      },
    }),
  });
  await until(
    `document.querySelectorAll('[data-action="answer"]').length === 2`,
  );
  check(
    (await evaluate(`document.querySelector(".question-card b") === null`)) &&
      (await evaluate(
        `document.querySelector(".question-text").textContent.includes("<b>not bold</b>")`,
      )),
    "question text is set as text, not markup",
  );
  // A render while a choice has focus keeps focus on that choice.
  await evaluate(
    `document.querySelector('[data-choice="Request changes"]').focus()`,
  );
  push({
    kind: "session-entries",
    entries: [
      {
        id: "web:s1:progress",
        at: null,
        kind: "progress",
        text: "A collaborator wrote.",
      },
    ],
  });
  await until(`document.body.textContent.includes("A collaborator wrote.")`);
  check(
    (await evaluate(`document.activeElement?.dataset?.choice`)) ===
      "Request changes",
    "a render keeps focus on the chosen answer",
  );
  await evaluate(`document.querySelector('[data-choice="Approve"]').focus()`);
  await enter();
  await until(`!document.querySelector(".question-card")`);
  await sleep(100);
  check(
    posts.some(
      (p) =>
        p.action === "answers" &&
        p.questionId === "d1" &&
        p.choice === "Approve",
    ),
    "answering posts the question ID and choice",
  );
  check(
    (await evaluate(`document.activeElement?.id`)) === "composer-input",
    "focus moves to the composer after the question closes",
  );

  // An ended session: no Live pill and no session section. The run is no
  // longer active, so only the session could show the pill.
  detail = {
    ...detail,
    run: {
      ...detail.run,
      outcome: "incomplete",
      finishedAt: "2026-11-19T10:30:00Z",
    },
  };
  for (const listener of listeners)
    listener({
      id: `0000000a-${++sequence}`,
      kind: "reset",
      issue: response(),
    });
  await sleep(200);
  check(
    await evaluate(`Boolean(document.querySelector(".connection-state"))`),
    "a live session shows the connection state",
  );
  push({
    kind: "session",
    session: header({
      state: "ended",
      ended: { reason: "paused", message: "The Web session is paused." },
    }),
  });
  await until(`!document.querySelector(".web-session")`);
  check(
    !(await evaluate(`Boolean(document.querySelector(".connection-state"))`)),
    "an ended session shows no Live pill",
  );
  check(
    (await evaluate(
      `document.querySelector(".ihead .control button")?.textContent`,
    )) === "Resume",
    "a paused session offers Resume",
  );

  // A long stop reason is clamped with a toggle; a short one shows in full.
  const showReason = async (reason) => {
    detail = { ...detail, run: { ...detail.run, outcome: "stopped", reason } };
    for (const listener of listeners)
      listener({
        id: `0000000a-${++sequence}`,
        kind: "reset",
        issue: response(),
      });
    await until(
      `document.querySelector(".stop-reason-text")?.textContent === ${JSON.stringify(reason)}`,
    );
  };
  await showReason("Line 1\nLine 2\nLine 3\nLine 4");
  const clamped = await evaluate(`(() => {
    const b = document.querySelector(".stop-reason.is-clamped button");
    return b && { text: b.textContent, expanded: b.getAttribute("aria-expanded") };
  })()`);
  check(
    clamped?.text === "Show more" && clamped.expanded === "false",
    "a long stop reason is clamped with Show more",
  );
  await evaluate(`document.querySelector(".stop-reason button").focus()`);
  await enter();
  await until(
    `document.querySelector(".stop-reason button")?.getAttribute("aria-expanded") === "true"`,
  );
  check(
    await evaluate(`(() => {
      const b = document.querySelector(".stop-reason button");
      return b.textContent === "Show less" && document.activeElement === b &&
        b.closest(".stop-reason").classList.contains("is-expanded");
    })()`),
    "Show more expands the stop reason and keeps focus",
  );
  await showReason("Short reason.");
  check(
    await evaluate(`(() => {
      const r = document.querySelector(".stop-reason");
      return !!r && !r.classList.contains("is-clamped") && !r.querySelector("button");
    })()`),
    "a short stop reason shows in full with no toggle",
  );

  // On a short phone screen the header with a reason must not cover the
  // composer, and the expanded reason must stay reachable.
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 664,
    deviceScaleFactor: 1,
    mobile: true,
  });
  // A long title and artifact chips make the header as tall as a real one.
  const { summary: plain, artifacts } = detail;
  detail = {
    ...detail,
    artifacts: sample.details["247"].artifacts,
    summary: {
      ...detail.summary,
      title:
        "Implementation orchestrator can exhaust its spawn budget before an oracle-authorized repair",
    },
  };
  const long = Array.from({ length: 30 }, (_, i) => `Reason line ${i + 1}`);
  await showReason(long.join("\n"));
  // Hit tests run where the user is, with no scroll first.
  const visible = (selector) => `(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === node || node.contains(hit);
  })()`;
  await evaluate(`window.scrollTo(0, 0)`);
  // The header passes under the composer: its top edge stays on top.
  const composerOnTop = `(() => {
    const box = document.querySelector(".composer-box");
    const r = box.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 3);
    return hit === box || box.contains(hit);
  })()`;
  check(
    await evaluate(composerOnTop),
    "a header with a stop reason stays under the composer on a short screen",
  );
  check(
    await evaluate(
      `document.querySelector(".ihead").getBoundingClientRect().top === document.querySelector(".topbar").getBoundingClientRect().bottom`,
    ),
    "a header with a stop reason starts right below the top bar on a short screen",
  );
  check(
    await evaluate(`(() => {
      const next = document.querySelector(".ihead").nextElementSibling;
      const r = next.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 4);
      return !document.querySelector(".ihead").contains(hit);
    })()`),
    "a header with a stop reason does not cover the thread on a short screen",
  );
  check(
    await evaluate(visible("#composer-input")),
    "a long stop reason does not cover the composer on a short screen",
  );
  await evaluate(`document.querySelector(".stop-reason button").focus()`);
  await enter();
  await until(
    `document.querySelector(".stop-reason button")?.getAttribute("aria-expanded") === "true"`,
  );
  check(
    await evaluate(visible(".stop-reason button")),
    "Show less is in view right after Show more on a short screen",
  );
  check(
    await evaluate(visible("#composer-input")),
    "an expanded stop reason does not cover the composer on a short screen",
  );
  check(
    await evaluate(composerOnTop),
    "an expanded header stays under the composer on a short screen",
  );
  // Many long labels on a phone: each shows its full name, which touch users
  // cannot read in a tooltip, and the header leaves room for the thread.
  const reasoned = detail;
  const longLabel = "area/" + "unbroken".repeat(5);
  detail = {
    ...detail,
    run: { ...detail.run, reason: null },
    thread: Array.from({ length: 30 }, (_, i) => ({
      id: `label-${i}`,
      at: "2026-11-19T10:06:00Z",
      kind: "message",
      role: "person",
      author: "Reviewer",
      note: null,
      blocks: [
        { kind: "paragraph", content: [{ kind: "text", text: `Row ${i}` }] },
      ],
    })),
    summary: {
      ...detail.summary,
      labels: Array.from({ length: 8 }, (_, i) => ({
        name: longLabel + i,
        color: "#2ea043",
      })),
    },
  };
  for (const listener of listeners)
    listener({
      id: `0000000a-${++sequence}`,
      kind: "reset",
      issue: response(),
    });
  await until(`document.querySelectorAll(".ihead .label").length === 8`);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 320,
    height: 568,
    deviceScaleFactor: 1,
    mobile: true,
  });
  check(
    await evaluate(
      `[...document.querySelectorAll(".ihead .label")].every((l) => l.scrollWidth <= l.clientWidth) && document.documentElement.scrollWidth === 320`,
    ),
    "the issue header shows long label names in full on a phone",
  );
  for (const [width, height] of [
    [320, 568],
    [430, 932],
    [844, 390],
  ]) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await evaluate(`window.scrollTo(0, 900)`);
    check(
      await evaluate(
        `scrollY > 600 && document.querySelector(".ihead").getBoundingClientRect().bottom < innerHeight / 4`,
      ),
      `a header with many labels does not cover the thread at ${width}x${height}`,
    );
  }
  await send("Emulation.clearDeviceMetricsOverride");

  // A label changed on the host reaches an open page as a header update.
  // `detail` keeps the old labels, so a reload of the issue cannot pass this.
  const { thread: _thread, session: _session, ...issueHeader } = detail;
  const showLabels = (labels) =>
    push({
      kind: "header",
      header: { ...issueHeader, summary: { ...detail.summary, labels } },
      syncedAt: null,
    });
  const labelNames = `[...document.querySelectorAll(".ihead .label")].map((l) => l.textContent).join()`;
  showLabels([
    { name: "bug", color: "#d73a4a" },
    { name: "needs-info", color: null },
  ]);
  await until(`${labelNames} === "bug,needs-info"`);
  showLabels([]);
  await until(`!document.querySelector(".ihead-labels")`);
  detail = { ...reasoned, summary: plain, artifacts };

  // A refused start says why, and focus stays on the header control.
  detail = {
    ...detail,
    run: null,
    summary: { ...detail.summary, status: "none" },
  };
  push({ kind: "session", session: null });
  // A reset brings the page to the new run state.
  for (const listener of listeners)
    listener({
      id: `0000000a-${++sequence}`,
      kind: "reset",
      issue: response(),
    });
  await until(
    `document.querySelector('.ihead .control [data-action="start"]')`,
  );
  check(
    (await evaluate(
      `document.querySelector("#composer-input").placeholder`,
    )) !== "Live chat is not available yet.",
    "a sessions server has no view-only placeholder",
  );
  await evaluate(
    `document.querySelector('.ihead .control [data-action="start"]').focus()`,
  );
  await enter();
  await until(
    `document.querySelector('.ihead .control [data-action="pause"]')`,
  );
  await until(
    `document.querySelector('.ihead .control [data-action="start"]')`,
  );
  await sleep(100);
  check(
    (
      await evaluate(`document.querySelector(".composer-hint").textContent`)
    ).includes("Issue #298 is not open."),
    "a refused start shows its reason",
  );
  check(
    (await evaluate(`document.activeElement?.tagName`)) === "BUTTON",
    "focus stays on the header control after the start",
  );
  // A new entry on a long recorded thread keeps the reader's place: the
  // page height must not collapse when the thread is rendered again.
  detail = {
    ...detail,
    run: { ...detail.run, outcome: "active" },
    thread: Array.from({ length: 80 }, (_, i) => ({
      id: `r${i}`,
      at: "2026-11-19T09:00:00Z",
      kind: "progress",
      text: `Progress ${i} `.repeat(60),
    })),
    session: { ...header({ state: "replying" }), entries: [] },
  };
  for (const listener of listeners)
    listener({
      id: `0000000a-${++sequence}`,
      kind: "reset",
      issue: response(),
    });
  await until(`document.querySelectorAll(".is-recorded > .ev").length >= 80`);
  await sleep(200);
  await evaluate(`window.scrollTo(0, 4000)`);
  await sleep(200);
  const before = await evaluate(`document.documentElement.scrollHeight`);
  push({
    kind: "session-entries",
    entries: [
      {
        id: "web:s1:long",
        at: "2026-11-19T10:07:00Z",
        kind: "message",
        role: "agent",
        author: null,
        note: null,
        blocks: [
          { kind: "paragraph", content: [{ kind: "text", text: "More." }] },
        ],
      },
    ],
  });
  await until(`document.body.textContent.includes("More.")`);
  await sleep(200);
  check(
    (await evaluate(`document.documentElement.scrollHeight`)) >= before,
    "a new entry does not shrink a long thread",
  );
  check(
    (await evaluate(`Math.round(window.scrollY)`)) === 4000,
    "a new entry keeps the reader's place in a long thread",
  );
  // A live update keeps the scroll inside an open tool result.
  push({
    kind: "session-entries",
    entries: [
      {
        id: "web:s1:tool-long",
        at: "2026-11-19T10:08:00Z",
        kind: "tool",
        name: "bash",
        state: "completed",
        arguments: { command: "seq 200" },
        result: Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n"),
      },
    ],
  });
  await until(`document.querySelector('[data-key="web:s1:tool-long"]')`);
  await evaluate(
    `(() => { const d = document.querySelector('[data-key="web:s1:tool-long"]'); d.open = true; d.querySelectorAll("pre")[1].scrollTop = 300; })()`,
  );
  await sleep(200);
  push({ kind: "session", session: header({ state: "idle" }) });
  await sleep(400);
  check(
    (await evaluate(
      `Math.round(document.querySelector('[data-key="web:s1:tool-long"]').querySelectorAll("pre")[1].scrollTop)`,
    )) === 300,
    "a live update keeps the scroll inside an open tool result",
  );
  // A live update keeps the scroll inside a wide code block or table in an
  // agent message.
  const wide = "x".repeat(400);
  push({
    kind: "session-entries",
    entries: [
      {
        id: "web:s1:wide",
        at: "2026-11-19T10:09:00Z",
        kind: "message",
        role: "agent",
        author: null,
        note: null,
        blocks: [
          { kind: "code", text: wide },
          {
            kind: "table",
            headers: ["Wide"],
            rows: [[wide]],
          },
        ],
      },
    ],
  });
  const wideBoxes = `document.querySelector('[data-event-id="web:s1:wide"]').querySelectorAll(".prose pre, .prose table")`;
  await until(
    `document.querySelector('[data-event-id="web:s1:wide"]')?.querySelectorAll(".prose pre, .prose table").length === 2`,
  );
  await evaluate(`${wideBoxes}.forEach((node) => { node.scrollLeft = 200; })`);
  await sleep(200);
  push({ kind: "session", session: header({ state: "replying" }) });
  await sleep(400);
  check(
    JSON.stringify(
      await evaluate(
        `[...${wideBoxes}].map((node) => Math.round(node.scrollLeft))`,
      ),
    ) === "[200,200]",
    "a live update keeps the scroll inside a wide code block and table",
  );
  // A keyboard reader scrolls a wide block with the arrow keys. A live update
  // keeps focus on that block.
  await evaluate(`${wideBoxes}[1].focus()`);
  push({ kind: "session", session: header({ state: "idle" }) });
  await sleep(400);
  check(
    await evaluate(`document.activeElement === ${wideBoxes}[1]`),
    "a live update keeps focus on a wide table in a message",
  );
  check(exceptions.length === 0, `no page exceptions (${exceptions.length})`);
} finally {
  socket?.close();
  browser.kill("SIGTERM");
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web session browser regressions passed: controls, one message per send, cleared composer, question card, focus, ended and refused sessions, stable scroll on long threads, inside tool results and inside wide message blocks.",
);
