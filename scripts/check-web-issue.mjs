// Real-browser checks for scrolling on the issue page:
// CHROMIUM=/path/to/chromium node scripts/check-web-issue.mjs
import assert from "node:assert/strict";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";
import { openBrowser } from "./browser-session.mjs";

const ISSUE = 298;
const EMPTY = 299;
const sample = await createSampleRunDataSource().snapshot();
const base = sample.details[String(ISSUE)];
const { artifacts } = Object.values(sample.details).find(
  (d) => d.artifacts.length,
);
const message = (id) => ({
  id,
  at: "2026-11-19T10:06:00Z",
  kind: "message",
  role: "agent",
  author: null,
  note: null,
  blocks: [
    {
      kind: "paragraph",
      content: [{ kind: "text", text: `Message ${id}. `.repeat(30) }],
    },
  ],
});
const tool = {
  id: "tool-last",
  at: "2026-11-19T10:07:00Z",
  kind: "tool",
  name: "bash",
  state: "completed",
  arguments: { command: "seq 60" },
  result: Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n"),
};
const session = (state, entries = []) => ({
  id: "s1",
  startedAt: "2026-11-19T10:05:00.000Z",
  state,
  status: null,
  question: null,
  ended: state === "ended" ? { reason: "finished", message: null } : null,
  entries,
});
const THREAD = [
  ...Array.from({ length: 60 }, (_, i) => message(`m${i}`)),
  tool,
];
const live = (number, patch) => ({
  ...base,
  summary: { ...base.summary, number, status: "idle", pullRequests: [] },
  run: {
    startedAt: "2026-11-19T10:00:00Z",
    activeSince: null,
    finishedAt: null,
    outcome: "active",
    reason: null,
  },
  artifacts,
  ...patch,
});
/** The issues on the server. Tests replace one to cause an update. */
const details = {
  [ISSUE]: live(ISSUE, { thread: THREAD, session: session("idle") }),
  [EMPTY]: live(EMPTY, {
    thread: [],
    session: null,
    run: null,
    body: "A long issue text. ".repeat(900),
  }),
};
const listeners = new Set();
let sequence = 1;
let failNext = false;
const response = (issue) => ({
  schemaVersion: 1,
  repository: sample.repository,
  source: "live",
  revision: "r" + sequence,
  syncedAt: null,
  sessions: true,
  issue: details[issue],
});
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  source: {
    async snapshot(selection) {
      if (selection && failNext) {
        failNext = false;
        throw Error("The run files are busy.");
      }
      return { ...sample, source: "live", sessions: true, details };
    },
    subscribe({ issue }, listener) {
      const entry = { issue, listener };
      listeners.add(entry);
      listener({
        id: `0000000a-${sequence}`,
        kind: "reset",
        issue: response(issue),
      });
      return () => listeners.delete(entry);
    },
  },
});
const failures = [];
const check = (condition, text) => {
  if (!condition) failures.push(text);
};
let browser;
try {
  browser = await openBrowser(`${server.url}#/issue/${ISSUE}`);
  const { evaluate, until, send, viewport, exceptions } = browser;
  const settled = () =>
    evaluate(
      "new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,60))))",
    );
  /** Change an issue on the server and wait for the page to show it. */
  async function push(patch, issue = ISSUE) {
    details[issue] = { ...details[issue], ...patch };
    await evaluate("document.querySelector('.thread').dataset.old = '1'");
    sequence += 1;
    for (const entry of listeners)
      if (entry.issue === issue)
        entry.listener({
          id: `0000000a-${sequence}`,
          kind: "reset",
          issue: response(issue),
        });
    await until("!document.querySelector('.thread')?.dataset.old");
    await settled();
  }
  let added = 0;
  const addEntry = () =>
    push({
      session: session("idle", [
        ...(details[ISSUE].session?.entries ?? []),
        message(`new${++added}`),
      ]),
    });
  const place = () =>
    evaluate(`(() => {
      const jump = document.querySelector('.composer .jump');
      return {
        y: Math.round(scrollY),
        away: Math.round(document.documentElement.scrollHeight - innerHeight - scrollY),
        jump: jump && !jump.hidden ? jump.textContent : null,
      };
    })()`);
  const away = async (distance) => {
    await evaluate(
      `window.scrollTo({ top: document.documentElement.scrollHeight - innerHeight - ${distance}, behavior: 'instant' })`,
    );
    await settled();
    return place();
  };
  const go = async (hash, selector) => {
    await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await until(`document.querySelector(${JSON.stringify(selector)})`);
    await settled();
  };
  const onIssue = (number) => `.ihead[data-issue="${number}"]`;
  const board = () => go("#/board", ".board");
  const show = (value) => JSON.stringify(value);

  await viewport(1440, 900);
  await until(`document.querySelector('${onIssue(ISSUE)}')`);
  await settled();

  // 1. A direct link opens at the latest message.
  let at = await place();
  check(
    at.y > 1000 && at.away <= 1 && at.jump === null,
    `a direct link opens at the end: ${show(at)}`,
  );

  // 5. Opening a tool step does not move the page.
  await evaluate(
    "document.querySelector('[data-key=\"tool-last\"] summary').click()",
  );
  await settled();
  const opened = await place();
  check(
    opened.y === at.y && opened.away > 120,
    `an opened tool step does not move the page: ${show({ at, opened })}`,
  );
  await evaluate(
    "document.querySelector('[data-key=\"tool-last\"] summary').click()",
  );

  // 2. At the end, the page follows new entries.
  await away(0);
  await addEntry();
  at = await place();
  check(
    at.away <= 1 && at.jump === null,
    `the page follows a new entry at the end: ${show(at)}`,
  );

  // 4 and 3. Further up it stays, and the button counts new entries.
  let up = await away(400);
  check(up.jump === "Latest ↓", `the button offers the end: ${show(up)}`);
  const y = up.y;
  await addEntry();
  up = await place();
  check(
    up.y === y && up.jump === "1 new ↓",
    `one new entry is counted and the page stays: ${show(up)}`,
  );
  await evaluate("document.querySelector('.composer .jump')?.focus()");
  await addEntry();
  up = await place();
  check(
    up.y === y &&
      up.jump === "2 new ↓" &&
      (await evaluate("document.activeElement?.className ?? ''")).includes(
        "jump",
      ),
    `an update keeps the focus on the button: ${show(up)}`,
  );
  await evaluate("document.querySelector('.composer .jump')?.click()");
  await settled();
  at = await place();
  check(
    at.away <= 1 &&
      at.jump === null &&
      (await evaluate("document.activeElement?.id")) === "app",
    `the button goes to the end and hands over the focus: ${show(at)}`,
  );

  // An update during a smooth scroll to the end does not stop it halfway.
  await send("Emulation.setEmulatedMedia", { features: [] });
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await settled();
  await evaluate(
    "document.querySelector('.composer .jump')?.click(); new Promise((r) => setTimeout(r, 60))",
  );
  await addEntry();
  await evaluate("new Promise((r) => setTimeout(r, 1200))");
  at = await place();
  check(at.away <= 1, `an update keeps a jump going: ${show(at)}`);
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });

  // 9. A session that ends takes its entries along; the count restarts.
  // Start far enough up to stay away from the end of the shorter page.
  await away(3000);
  await push({ session: session("idle", ["a", "b", "c"].map(message)) });
  await push({ session: session("ended", ["a", "b", "c"].map(message)) });
  up = await place();
  check(
    up.jump === "Latest ↓",
    `an ended session resets the count: ${show(up)}`,
  );

  // 6. A document link on the same issue does not move the page.
  up = await away(400);
  const close = async () => {
    await evaluate("document.querySelector('[data-vw=close]').click()");
    await settled();
  };
  const linked = `#/issue/${ISSUE}?artifact=${artifacts[0].id}`;
  await go(linked, "#viewer[open]");
  await close();
  at = await place();
  check(
    at.y === up.y,
    `a document on the same issue keeps the place: ${show({ up, at })}`,
  );
  await board();
  await go(linked, "#viewer[open]");
  await close();
  at = await place();
  check(
    at.away <= 1,
    `a document link from the board opens the issue at the end: ${show(at)}`,
  );

  // 7. An issue without entries opens at the top.
  await go(`#/issue/${EMPTY}`, onIssue(EMPTY));
  at = await place();
  check(
    at.y === 0 && at.away > 120 && at.jump === null,
    `an issue without entries opens at the top: ${show(at)}`,
  );

  // 8. After an error, a retry opens at the end.
  await board();
  failNext = true;
  await go(`#/issue/${ISSUE}`, "[data-action=reload]");
  await evaluate("document.querySelector('[data-action=reload]').click()");
  await until(`document.querySelector('${onIssue(ISSUE)}')`);
  await settled();
  at = await place();
  check(at.away <= 1, `a retry opens at the end: ${show(at)}`);

  check(exceptions.length === 0, `no page exceptions: ${show(exceptions)}`);
} finally {
  await browser?.close();
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web issue page browser regressions passed: opening at the latest message, following, counting new entries, document links and retries.",
);
