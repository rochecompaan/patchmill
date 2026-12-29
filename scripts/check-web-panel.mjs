// Real-browser checks for issue text and comments:
// CHROMIUM=/path/to/chromium node scripts/check-web-panel.mjs
import assert from "node:assert/strict";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";
import { openBrowser } from "./browser-session.mjs";

const LIVE = 298;
const OTHER = 206;
/** An issue without a run or a message. */
const EMPTY = 233;
const LINK = "https://example.com/linked";
const sample = await createSampleRunDataSource().snapshot();
const { artifacts } = Object.values(sample.details).find(
  (d) => d.artifacts.length,
);
const text = (value) => ({
  kind: "paragraph",
  content: [{ kind: "text", text: value }],
});
let posted = 0;
/** A comment, or the description with the address of the issue. */
const post = (author, ...blocks) => ({
  author,
  at: "2026-11-19T10:06:00Z",
  url: `https://github.com/example/repo/issues/1#comment-${++posted}`,
  blocks,
});
const message = (id, length = 30) => ({
  id,
  at: "2026-11-19T10:06:00Z",
  kind: "message",
  role: "agent",
  author: null,
  note: null,
  blocks: [text(`Message ${id}. `.repeat(length))],
});

/** The board and the issues on the server. Tests change them. */
let issues = sample.issues.map((i) => ({
  ...i,
  commentCount: i.number === LIVE ? 2 : 0,
}));
const summary = (number) => issues.find((i) => i.number === number);
let emptyThread = [];
const emptySession = {
  id: "s2",
  startedAt: "2026-11-19T10:05:00.000Z",
  state: "idle",
  status: null,
  question: null,
  ended: null,
  entries: [],
};
let thread = Array.from({ length: 40 }, (_, i) => message(`m${i}`));
const detail = (number) => ({
  ...sample.details[String(LIVE)],
  summary: { ...summary(number), status: "idle", pullRequests: [] },
  run: {
    startedAt: "2026-11-19T10:00:00Z",
    activeSince: null,
    finishedAt: null,
    outcome: "active",
    reason: null,
  },
  session: {
    id: "s1",
    startedAt: "2026-11-19T10:05:00.000Z",
    state: "idle",
    status: null,
    question: null,
    ended: null,
    entries: [],
  },
  artifacts,
  thread,
  ...(number === EMPTY
    ? {
        run: null,
        session: emptySession,
        thread: emptyThread,
        artifacts: [],
        summary: {
          ...summary(number),
          status: "idle",
          pullRequests: [],
          documentLinks: [{ kind: "plan", url: LINK }],
        },
      }
    : {}),
});
const comments = [
  post("ada", text("A comment. ".repeat(200)), {
    kind: "paragraph",
    content: [{ kind: "link", text: "A linked page", href: LINK }],
  }),
  post(null, text("Another comment. ".repeat(200))),
];
/** Requests for issue text, and how the server answers them. */
const requests = [];
let delay = 0;
let failing = false;
async function issueText(number) {
  requests.push(number);
  if (delay) await new Promise((r) => setTimeout(r, delay));
  if (failing) throw Error("secret command output");
  return {
    schemaVersion: 1,
    number,
    title: summary(number)?.title ?? "Gone",
    url: `https://github.com/example/repo/issues/${number}`,
    hostName: "GitHub",
    description: {
      ...post(
        "grace",
        text(`Description of ${number}. `.repeat(60)),
        { kind: "code", lang: null, text: "wide code ".repeat(60) },
        {
          kind: "table",
          headers: Array.from({ length: 14 }, (_, i) => `Header ${i}`),
          rows: [Array.from({ length: 14 }, (_, i) => `Cell number ${i}`)],
        },
        text("averylongidentifierwithoutanybreaks".repeat(8)),
        text("The end of the description. ".repeat(60)),
      ),
      url: `https://github.com/example/repo/issues/${number}`,
    },
    comments: number === OTHER ? [] : [...comments],
    readAt: new Date().toISOString(),
    stale: false,
  };
}

const listeners = new Set();
let sequence = 1;
const response = (issue) => ({
  schemaVersion: 1,
  repository: sample.repository,
  source: "live",
  revision: "r" + sequence,
  syncedAt: null,
  sessions: true,
  issue: detail(issue),
});
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  waitFeed: {
    subscribe(send) {
      send({
        kind: "waits",
        issues: [
          {
            issue: LIVE,
            title: "Waiting",
            wait: { reason: "question" },
            waits: [],
            since: "2026-11-19T10:00:00Z",
          },
        ],
      });
      return () => {};
    },
    close() {},
  },
  source: {
    snapshot: async () => ({
      ...sample,
      source: "live",
      sessions: true,
      syncedAt: null,
      issues,
      details: Object.fromEntries(
        issues.map(({ number }) => [String(number), detail(number)]),
      ),
    }),
    issueText,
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
const check = (condition, message) => {
  if (!condition) failures.push(message);
};
const show = (value) => JSON.stringify(value);
let browser;
try {
  browser = await openBrowser(server.url);
  const { evaluate, until, send, viewport, exceptions } = browser;
  const settled = () =>
    evaluate(
      "new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,60))))",
    );
  const CODES = {
    Escape: 27,
    Enter: 13,
    Tab: 9,
    ArrowLeft: 37,
    ArrowRight: 39,
  };
  async function key(name) {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: name,
        code: name,
        windowsVirtualKeyCode: CODES[name],
        ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
      });
    await settled();
  }
  /** Click with the focus on the button, as a mouse click does. */
  async function click(selector) {
    await evaluate(
      `(() => { const n = document.querySelector(${show(selector)}); n.focus({ preventScroll: true }); n.click(); })()`,
    );
    await settled();
  }
  const go = async (hash, selector) => {
    await evaluate(`location.hash = ${show(hash)}`);
    await until(`document.querySelector(${show(selector)})`);
    await settled();
  };
  const board = () => go("#/board", "[data-board-view]");
  const page = (number) =>
    go(`#/issue/${number}`, `.ihead[data-issue="${number}"]`);
  const button = (number) => `#app [data-issue-text="${number}"]`;
  const loaded = (number) =>
    until(
      `document.querySelector('.issue-panel .prose')?.textContent.includes("Description of ${number}.")`,
    );
  /** What the reader sees of the panel. */
  const panel = () =>
    evaluate(`(() => {
      const nodes = document.querySelectorAll('.issue-panel');
      const focus = document.activeElement;
      return {
        count: nodes.length,
        label: nodes[0]?.getAttribute('aria-label') ?? null,
        title: nodes[0]?.querySelector('.panel-title')?.textContent ?? null,
        focus: focus.closest('.issue-panel')
          ? focus.className || focus.getAttribute('href') || focus.dataset.action
          : focus.dataset.issueText ? 'button ' + focus.dataset.issueText
          : focus.dataset.action ?? focus.id ?? focus.tagName,
        inPanel: focus.closest('.issue-panel') !== null,
        expanded: [...document.querySelectorAll('[data-issue-text][aria-expanded=true]')].map((n) => n.dataset.issueText),
        outlined: [...document.querySelectorAll('.is-reading')].map((n) => n.dataset.issueCard),
        inert: document.querySelector('#app').inert,
        note: nodes[0]?.querySelector('.issue-text-note')?.textContent ?? null,
        posts: nodes[0]?.querySelectorAll('.post').length ?? 0,
        scroll: Math.round(nodes[0]?.querySelector('.panel-body').scrollTop ?? 0),
      };
    })()`);
  const setView = async (view) => {
    await click(`#view-switch [data-view="${view}"]`);
    await until(`document.querySelector('[data-board-view="${view}"]')`);
  };
  /** Change the board on the server and wait for the browser to load it. */
  async function updateBoard(patch) {
    issues = patch(issues);
    await evaluate(
      "document.querySelector('[data-board-view]').dataset.old = '1'",
    );
    await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await until("!document.querySelector('[data-board-view]')?.dataset.old");
    await settled();
  }
  async function pushIssue() {
    await evaluate("document.querySelector('.thread').dataset.old = '1'");
    sequence += 1;
    for (const { issue, listener } of listeners)
      listener({
        id: `0000000a-${sequence}`,
        kind: "reset",
        issue: response(issue),
      });
    await until("!document.querySelector('.thread')?.dataset.old");
    await settled();
  }
  /** Let the browser ask for the text again, as after a minute. */
  async function minute() {
    const before = requests.length;
    await evaluate(
      "window.minutes = (window.minutes ?? 0) + 1; document.dispatchEvent(new Event('visibilitychange'))",
    );
    for (let i = 0; requests.length === before && i < 100; i++)
      await new Promise((r) => setTimeout(r, 20));
    check(requests.length > before, "the text loads again after a minute");
    await settled();
  }

  await viewport(1440, 900);
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await evaluate(
    "(() => { const now = Date.now; Date.now = () => now() + (window.minutes ?? 0) * 61000; })()",
  );
  await until("document.querySelector('.board')");
  await settled();
  check(requests.length === 0, "the board causes no request for issue text");

  // Open, close and change it, from every place.
  for (const place of ["columns", "rows", "issue"]) {
    if (place === "issue") await page(LIVE);
    else {
      await board();
      await setView(place);
    }
    if (place === "issue") {
      await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
      await settled();
    }
    delay = 400;
    await click(button(LIVE));
    let now = await panel();
    check(
      now.count === 1 &&
        now.label === `Issue #${LIVE}` &&
        now.title === summary(LIVE).title &&
        now.note?.startsWith("Loading") &&
        now.focus === "panel-title" &&
        now.expanded.join() === String(LIVE) &&
        !now.inert,
      `${place}: the panel opens at once: ${show(now)}`,
    );
    await loaded(LIVE);
    delay = 0;
    now = await panel();
    check(
      now.posts === 3 && now.note === null && now.focus === "panel-title",
      `${place}: the text arrives: ${show(now)}`,
    );
    if (place !== "issue")
      check(
        now.outlined.join() === String(LIVE),
        `${place}: the issue is outlined: ${show(now)}`,
      );
    for (const [name, close] of [
      ["its button", () => click(button(LIVE))],
      ["the close button", () => click(".issue-panel .panel-close")],
      ["Escape", () => key("Escape")],
    ]) {
      await close();
      now = await panel();
      check(
        now.count === 0 &&
          now.focus === `button ${LIVE}` &&
          !now.expanded.length &&
          !now.outlined.length,
        `${place}: ${name} closes the panel: ${show(now)}`,
      );
      await key("Enter");
      now = await panel();
      check(now.count === 1, `${place}: Enter opens it: ${show(now)}`);
      await loaded(LIVE);
    }
    if (place !== "issue") {
      await click(button(OTHER));
      await loaded(OTHER);
      now = await panel();
      check(
        now.count === 1 &&
          now.title === summary(OTHER).title &&
          now.expanded.join() === String(OTHER) &&
          now.posts === 1 &&
          now.focus === "panel-title",
        `${place}: another button changes the issue: ${show(now)}`,
      );
    }
    await key("Escape");
  }

  // A document viewer, the name dialog and the waiting menu close first.
  for (const [name, open, gone] of [
    [
      "a document",
      "#app [data-artifact-id]",
      "!document.querySelector('dialog[open]')",
    ],
    [
      "the name",
      "[data-action=name]",
      "!document.querySelector('dialog[open]')",
    ],
    [
      "the waiting menu",
      "#waiting-root button",
      "!document.querySelector('.wait-menu:not([hidden])')",
    ],
  ]) {
    await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
    await click(button(LIVE));
    await loaded(LIVE);
    await click(open);
    check(!(await evaluate(gone)), `${name} opens over the panel`);
    await key("Escape");
    check(
      (await evaluate(gone)) && (await panel()).count === 1,
      `Escape closes only ${name}: ${show(await panel())}`,
    );
    await key("Escape");
    check(
      (await panel()).count === 0,
      `the second Escape closes the panel after ${name}`,
    );
  }

  // Escape in the message box closes the panel and leaves the reader there.
  await click(button(LIVE));
  await evaluate("document.querySelector('#composer-input').focus()");
  check(!(await panel()).inPanel, "the message box takes the focus");
  await key("Escape");
  let now = await panel();
  check(
    now.count === 0 && now.focus !== `button ${LIVE}`,
    `Escape in the message box keeps the focus there: ${show(now)}`,
  );

  // Another page closes it.
  await click(button(LIVE));
  await board();
  now = await panel();
  check(
    now.count === 0 && now.focus !== `button ${LIVE}`,
    `another page closes the panel: ${show(now)}`,
  );

  // Updates keep the panel, its place and its focus.
  await setView("columns");
  await click(button(LIVE));
  await loaded(LIVE);
  await evaluate(
    `document.querySelector('.issue-panel .prose a[href="${LINK}"]').focus()`,
  );
  await settled();
  const linkTop = () =>
    evaluate(
      `Math.round(document.querySelector('.issue-panel .prose a[href="${LINK}"]').getBoundingClientRect().top)`,
    );
  const before = { ...(await panel()), top: await linkTop() };
  check(before.scroll > 200, `the reader is in the text: ${show(before)}`);
  const same = async (what) => {
    const after = { ...(await panel()), top: await linkTop() };
    check(
      after.count === 1 &&
        after.focus === LINK &&
        Math.abs(after.top - before.top) <= 1,
      `${what} keeps the place in the panel: ${show({ before, after })}`,
    );
    return after;
  };
  await updateBoard((all) =>
    all.map((i) => (i.number === LIVE ? { ...i, title: "A new title" } : i)),
  );
  let after = await same("an update of the board");
  check(
    after.title === "A new title" &&
      after.outlined.join() === String(LIVE) &&
      after.expanded.join() === String(LIVE),
    `the update shows in the panel and on the card: ${show(after)}`,
  );
  comments.push(post("ada", text("A late comment.")));
  await minute();
  await until("document.querySelectorAll('.issue-panel .post').length === 4");
  await same("a new comment");
  failing = true;
  await minute();
  await until("document.querySelector('.issue-panel .is-stale')");
  await same("a failed check for changes");
  failing = false;
  await minute();
  await until("!document.querySelector('.issue-panel .is-stale')");
  await same("a check that works again");
  await evaluate("document.querySelector('.issue-text').dataset.old = '1'");
  await minute();
  await updateBoard((all) =>
    all.map((i) => (i.number === OTHER ? { ...i, title: "Another title" } : i)),
  );
  check(
    await evaluate("document.querySelector('.issue-text').dataset.old === '1'"),
    "an update without a change of the text does not draw it again",
  );
  const [first] = comments;
  comments[0] = {
    ...first,
    blocks: [
      {
        kind: "paragraph",
        content: [{ kind: "link", text: "New", href: `${LINK}/new` }],
      },
      ...first.blocks,
    ],
  };
  await minute();
  await until(
    `document.querySelector('.issue-panel .prose a[href="${LINK}/new"]')`,
  );
  after = await panel();
  check(
    after.focus === LINK,
    `a new link before the focused one keeps the focus: ${show(after)}`,
  );
  comments[0] = first;
  await minute();
  await until(
    `!document.querySelector('.issue-panel .prose a[href="${LINK}/new"]')`,
  );
  await same("a comment that is changed back");
  comments.unshift(
    post("grace", text("An early comment. ".repeat(40)), {
      kind: "code",
      lang: null,
      text: "early code ".repeat(60),
    }),
  );
  await minute();
  await until("document.querySelectorAll('.issue-panel .post').length === 5");
  await same("a comment before the one in view");
  comments.shift();
  await minute();
  await until("document.querySelectorAll('.issue-panel .post').length === 4");
  await same("a deleted comment before the one in view");

  // A wide code block that the reader scrolls with the arrow keys.
  const code = () =>
    evaluate(`(() => {
      const box = document.querySelector('.issue-panel .post pre');
      return { focus: document.activeElement === box, left: box.scrollLeft };
    })()`);
  await evaluate(`(() => {
    const box = document.querySelector('.issue-panel .post pre');
    box.focus({ preventScroll: true });
    box.scrollLeft = 200;
  })()`);
  const late = comments.pop();
  await minute();
  await until("document.querySelectorAll('.issue-panel .post').length === 3");
  const box = await code();
  check(
    box.focus && box.left === 200,
    `an update keeps the focus on a wide code block: ${show(box)}`,
  );
  comments.push(late);
  await minute();
  await until("document.querySelectorAll('.issue-panel .post').length === 4");
  await evaluate(
    `document.querySelector('.issue-panel .prose a[href="${LINK}"]').focus({ preventScroll: true })`,
  );
  const { column } = summary(LIVE);
  const target = column === "review" ? "ready" : summary(OTHER).column;
  await updateBoard((all) =>
    all.map((i) => (i.number === LIVE ? { ...i, column: target } : i)),
  );
  after = await same("a move to another column");
  check(
    after.outlined.join() === String(LIVE),
    `the outline follows the issue: ${show(after)}`,
  );
  const kept = issues;
  await updateBoard((all) => all.filter((i) => i.number !== LIVE));
  after = await same("an issue that leaves the board");
  check(!after.outlined.length, "nothing is outlined without the issue");
  const place = () =>
    evaluate(
      "({ y: Math.round(scrollY), left: Math.round(document.querySelector('.board')?.scrollLeft ?? 0) })",
    );
  let from = await place();
  await key("Escape");
  await key("Tab");
  let to = await place();
  check(
    (await panel()).count === 0 && show(from) === show(to),
    `Tab does not move the board without the button: ${show({ from, to })}`,
  );
  await updateBoard(() => kept);

  // The arrow keys and the last column.
  await click(button(OTHER));
  await loaded(OTHER);
  from = await place();
  await key("ArrowRight");
  to = await place();
  check(show(from) === show(to), "arrow keys in the panel move no columns");
  const arrows = () =>
    evaluate(`(() => {
      const b = document.querySelector('.board');
      return {
        right: !document.querySelector('.board-arrow.is-right').hidden,
        more: b.scrollLeft + b.clientWidth < b.scrollWidth - 8,
      };
    })()`);
  let arrow = await arrows();
  check(
    arrow.more && arrow.right,
    `the panel makes the board narrower: ${show(arrow)}`,
  );
  await evaluate(
    "document.querySelector('.board').scrollTo({ left: 9999, behavior: 'instant' })",
  );
  await settled();
  const edges = await evaluate(`({
    column: [...document.querySelectorAll('.col')].at(-1).getBoundingClientRect().right,
    panel: document.querySelector('.issue-panel').getBoundingClientRect().left,
  })`);
  check(
    edges.column <= edges.panel,
    `the last column is next to the panel: ${show(edges)}`,
  );
  await key("Escape");
  arrow = await arrows();
  check(
    arrow.more === arrow.right,
    `the arrows are right after closing: ${show(arrow)}`,
  );

  // An error, and Try again.
  failing = true;
  await click(button(OTHER));
  await until("document.querySelector('[data-action=retry-issue-text]')");
  now = await panel();
  check(
    now.note === "Could not read the issue." &&
      (await evaluate("!!document.querySelector('.board .card')")) &&
      !(await evaluate("document.body.textContent.includes('secret')")),
    `a failure shows in the panel only: ${show(now)}`,
  );
  failing = false;
  await click("[data-action=retry-issue-text]");
  await loaded(OTHER);
  now = await panel();
  check(
    now.inPanel && now.posts === 1,
    `Try again loads the text and keeps the focus: ${show(now)}`,
  );
  await key("Escape");

  // The issue page keeps the place of the reader.
  const reader = () =>
    evaluate(`(() => {
      const bar = Math.max(
        document.querySelector('.topbar').getBoundingClientRect().bottom,
        document.querySelector('.ihead.is-pinned')?.getBoundingClientRect().bottom ?? 0,
      );
      const first = [...document.querySelectorAll('.thread [data-event-id]')]
        .find((n) => n.getBoundingClientRect().bottom > bar + 60);
      return {
        away: Math.round(document.documentElement.scrollHeight - innerHeight - scrollY),
        y: Math.round(scrollY),
        id: first?.dataset.eventId,
        top: Math.round(first?.getBoundingClientRect().top ?? 0),
      };
    })()`);
  await page(LIVE);
  await click("[data-action=pin-header]");
  let at = await reader();
  check(at.away <= 1, `the page opens at the end: ${show(at)}`);
  await click(button(LIVE));
  at = await reader();
  check(at.away <= 1, `opening keeps the latest message: ${show(at)}`);
  await loaded(LIVE);
  await pushIssue();
  now = await panel();
  check(
    now.count === 1 && now.inPanel && (await reader()).away <= 1,
    `an update of the issue keeps the panel: ${show(now)}`,
  );
  await key("Escape");
  at = await reader();
  check(at.away <= 1, `closing keeps the latest message: ${show(at)}`);
  await evaluate(
    "window.scrollTo({ top: document.documentElement.scrollHeight / 2, behavior: 'instant' })",
  );
  await settled();
  for (const step of ["opening", "closing"]) {
    const was = await reader();
    await click(button(LIVE));
    const is = await evaluate(
      `Math.round(document.querySelector('[data-event-id="${was.id}"]').getBoundingClientRect().top)`,
    );
    check(
      Math.abs(is - was.top) <= 2,
      `${step} keeps the message in view: ${show({ was, is })}`,
    );
  }
  await click("[data-action=unpin-header]");
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await settled();
  await click(button(LIVE));
  check((await reader()).y === 0, "opening at the top stays at the top");
  await evaluate("window.scrollTo({ top: 2000, behavior: 'instant' })");
  await settled();
  await key("Escape");
  at = await reader();
  await key("Tab");
  const next = await reader();
  check(
    Math.abs(next.y - at.y) < 900,
    `Tab stays near the reader after closing: ${show({ at, next })}`,
  );

  // Under a pinned header, messages of different lengths wrap to new heights.
  const long = thread;
  await board();
  await viewport(1101, 900);
  thread = long.map((_, i) => message(`mixed${i}`, 4 + ((i * 17) % 40)));
  await page(LIVE);
  await click("[data-action=pin-header]");
  const underHeader = () =>
    evaluate(`(() => {
      const edge = document.querySelector('.ihead.is-pinned').getBoundingClientRect().bottom;
      const first = [...document.querySelectorAll('.thread [data-event-id]')]
        .find((n) => n.getBoundingClientRect().bottom > edge + 1);
      return {
        id: first.dataset.eventId,
        below: Math.round(first.getBoundingClientRect().top - edge),
      };
    })()`);
  for (const part of [0.3, 0.5, 0.7]) {
    await evaluate(
      `window.scrollTo({ top: document.documentElement.scrollHeight * ${part}, behavior: 'instant' })`,
    );
    await settled();
    for (const step of ["opening", "closing"]) {
      const was = await underHeader();
      await click(button(LIVE));
      const is = await underHeader();
      check(
        was.id === is.id && Math.abs(was.below - is.below) <= 2,
        `${step} keeps the message under the pinned header: ${show({ was, is })}`,
      );
    }
  }
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await click("[data-action=unpin-header]");

  // A thread that fits until the panel makes the page narrower.
  await board();
  thread = long.slice(0, 3);
  await page(LIVE);
  const height = () =>
    evaluate("document.documentElement.scrollHeight - innerHeight");
  const fits = await height();
  await click(button(LIVE));
  at = await reader();
  check(
    fits <= 0 && at.y > 0 && at.away <= 1,
    `opening keeps the latest message of a short thread: ${show({ fits, at })}`,
  );
  await key("Escape");
  // One that almost fits: a reader at its top stays there.
  await board();
  thread = long.slice(0, 4);
  await page(LIVE);
  const rest = await height();
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await settled();
  await click(button(LIVE));
  at = await reader();
  check(
    rest > 0 && rest <= 120 && at.y === 0,
    `opening at the top of a short thread stays there: ${show({ rest, at })}`,
  );
  await key("Escape");
  thread = long;
  await board();
  await viewport(1440, 900);

  // An issue without messages shows its text on the page.
  const own = () =>
    evaluate(`(() => ({
      posts: document.querySelectorAll('.thread .post').length,
      note: document.querySelector('.thread .issue-text-note')?.textContent ?? null,
      retry: !!document.querySelector('.thread [data-action=retry-issue-text]'),
      y: Math.round(scrollY),
      away: Math.round(document.documentElement.scrollHeight - innerHeight - scrollY),
      input: document.querySelector('#composer-input').value,
      focus: document.activeElement.id,
      canType: !document.querySelector('#composer-input').disabled,
    }))()`);
  await board();
  let count = requests.length;
  await page(LIVE);
  let mine = await own();
  check(
    mine.posts === 0 && requests.length === count,
    `an issue with messages shows and requests no text: ${show(mine)}`,
  );
  await board();
  delay = 600;
  count = requests.length;
  await page(EMPTY);
  await evaluate("document.querySelector('#composer-input').focus()");
  await send("Input.insertText", { text: "A draft" });
  mine = await own();
  check(
    mine.canType && mine.note?.startsWith("Loading") && mine.posts === 0,
    `the message box works while the text loads: ${show(mine)}`,
  );
  const planning = await evaluate(
    "[...document.querySelectorAll('.ihead .artifacts')].map((row) => [...row.querySelectorAll('.art-label, .art-chip')].map((n) => n.querySelector('.issue-word')?.textContent ?? n.textContent))",
  );
  check(
    show(planning) === show([["Planning", "Issue", "Plan"]]),
    `a plan on the host is in the Planning row: ${show(planning)}`,
  );
  await until("document.querySelectorAll('.thread .post').length > 1");
  await settled();
  delay = 0;
  mine = await own();
  check(
    mine.posts === comments.length + 1 &&
      mine.y === 0 &&
      mine.away > 120 &&
      mine.input === "A draft" &&
      mine.focus === "composer-input" &&
      requests.length === count + 1,
    `the text arrives at the top and keeps the draft: ${show(mine)}`,
  );
  await evaluate("document.execCommand('undo')");
  mine = await own();
  check(
    mine.input === "",
    `the reader can undo the draft after the text arrives: ${show(mine)}`,
  );
  await click(button(EMPTY));
  await loaded(EMPTY);
  check(
    requests.length === count + 1,
    "the panel and the page share one request",
  );
  await key("Escape");
  check(
    (await own()).posts === comments.length + 1,
    "the page keeps its text after the panel closes",
  );
  await evaluate("window.scrollTo({ top: 1000, behavior: 'instant' })");
  await settled();
  const reading = await own();
  comments.push(post("ada", text("One more comment.")));
  await minute();
  await until(
    `document.querySelectorAll('.thread .post').length === ${comments.length + 1}`,
  );
  await settled();
  mine = await own();
  check(
    mine.y === reading.y,
    `a new comment does not move the page: ${show({ reading, mine })}`,
  );
  await evaluate("window.scrollTo({ top: 2000, behavior: 'instant' })");
  await settled();
  emptyThread = Array.from({ length: 30 }, (_, i) => message(`first${i}`));
  await pushIssue();
  mine = await own();
  check(
    mine.posts === 0 && mine.away <= 1 && mine.y > 0,
    `the first messages replace the text, at the end: ${show(mine)}`,
  );
  await board();
  emptyThread = [];
  failing = true;
  await page(EMPTY);
  await until(
    "document.querySelector('.thread [data-action=retry-issue-text]')",
  );
  mine = await own();
  check(
    mine.note === "Could not read the issue." && mine.canType,
    `a failure shows on the page: ${show(mine)}`,
  );
  failing = false;
  await click(".thread [data-action=retry-issue-text]");
  await until("document.querySelector('.thread .post')");
  await settled();
  check(
    await evaluate("document.activeElement !== document.body"),
    "Try again on the page keeps a focus",
  );

  // Every width, without a sideways scroll of the page.
  for (const width of [320, 390, 760, 1000, 1440]) {
    await viewport(width, 800);
    await page(EMPTY);
    await until("document.querySelector('.thread .post')");
    const wide = await evaluate(
      "document.documentElement.scrollWidth - document.documentElement.clientWidth",
    );
    check(wide <= 0, `the text on the page fits ${width}px: ${wide}`);
    for (const where of ["columns", "rows", "issue"]) {
      if (where === "issue") await page(LIVE);
      else {
        await board();
        await setView(where);
      }
      await click(button(LIVE));
      await loaded(LIVE);
      const box = await evaluate(`(() => {
        const p = document.querySelector('.issue-panel');
        const b = p.querySelector('.panel-body');
        const r = p.getBoundingClientRect();
        return {
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          room: document.documentElement.clientWidth,
          body: b.scrollWidth - b.clientWidth,
          left: Math.round(r.left), right: Math.round(r.right),
          width: Math.round(r.width),
          inert: document.querySelector('#app').inert,
        };
      })()`);
      check(
        box.page <= 0 &&
          box.body <= 0 &&
          box.right === box.room &&
          box.width === (width <= 760 ? box.room : Math.min(480, box.room)) &&
          box.inert === width <= 760,
        `${where} at ${width}px: the panel fits: ${show(box)}`,
      );
      await key("Escape");
      now = await panel();
      check(
        !now.inert && now.count === 0,
        `${where} at ${width}px: the page works again: ${show(now)}`,
      );
    }
  }
  await viewport(1440, 900);
  await board();
  await click(button(OTHER));
  await viewport(700, 900);
  await settled();
  check((await panel()).inert, "a narrow window makes the page inert");
  await viewport(1440, 900);
  await settled();
  check(!(await panel()).inert, "a wide window makes the page work again");
  await viewport(700, 900);
  await settled();
  await evaluate(`location.hash = '#/issue/${LIVE}'`);
  await until(`document.querySelector('.ihead[data-issue="${LIVE}"]')`);
  check(!(await panel()).inert, "another page is never inert");

  check(exceptions.length === 0, `no page exceptions: ${show(exceptions)}`);
} finally {
  await browser?.close();
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web issue text browser regressions passed: the panel, its focus, updates, errors and widths.",
);
