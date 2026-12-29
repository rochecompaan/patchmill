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
  }),
};
/** Fills the waiting menu. */
const waitFeed = {
  subscribe(send) {
    send({
      kind: "waits",
      issues: [
        {
          issue: ISSUE,
          title: base.summary.title,
          wait: { reason: "question" },
          waits: [],
          since: "2026-11-19T10:00:00Z",
        },
      ],
    });
    return () => {};
  },
  close() {},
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
  waitFeed,
  source: {
    async snapshot(selection) {
      if (selection && failNext) {
        failNext = false;
        throw Error("The run files are busy.");
      }
      return { ...sample, source: "live", sessions: true, details };
    },
    issueText: async (number) => ({
      schemaVersion: 1,
      number,
      title: base.summary.title,
      url: base.summary.url,
      hostName: "GitHub",
      description: {
        author: "ada",
        at: "2026-11-19T10:00:00Z",
        url: null,
        blocks: [
          {
            kind: "paragraph",
            content: [
              { kind: "text", text: "A long issue text. ".repeat(900) },
            ],
          },
        ],
      },
      comments: [],
      readAt: null,
      stale: false,
    }),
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
    opened.y === at.y && opened.away > 120 && opened.jump === "Latest ↓",
    `an opened tool step does not move the page, and the button shows: ${show({ at, opened })}`,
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
      (await evaluate("document.activeElement?.dataset.action")) ===
        "pin-header",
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
  const target = await evaluate("document.activeElement?.dataset.action");
  check(
    target === "pin-header",
    `a closed document link focuses a control in view: ${show(target)}`,
  );

  // 7. An issue without entries opens at the top.
  await go(`#/issue/${EMPTY}`, onIssue(EMPTY));
  await until("document.querySelector('.thread .post')");
  await settled();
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

  // The header scrolls away and one line takes its place.
  const LINK = "https://example.com/linked";
  const linkedMessage = {
    ...message("linked"),
    blocks: [
      {
        kind: "paragraph",
        content: [{ kind: "link", text: "A linked page", href: LINK }],
      },
    ],
  };
  await push({
    session: session("idle"),
    thread: [...THREAD.slice(0, 40), linkedMessage, ...THREAD.slice(40)],
  });
  const header = () =>
    evaluate(`(() => {
      const compact = document.querySelector('.compact');
      const full = document.querySelector('.ihead');
      const focus = document.activeElement;
      const bar = document.querySelector('.topbar').getBoundingClientRect().bottom;
      // The first message that starts below the bars, and where it is.
      const first = [...document.querySelectorAll('.thread [data-event-id]')]
        .find((n) => n.getBoundingClientRect().top > innerHeight * 0.7);
      return {
        shown: !!compact && !compact.inert,
        text: compact?.innerText.replace(/\\s+/g, ' ').trim(),
        height: compact?.getBoundingClientRect().height,
        page: document.documentElement.scrollHeight,
        side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        y: Math.round(scrollY),
        titles: document.querySelectorAll('h1').length,
        pinned: full.classList.contains('is-pinned'),
        full: { top: full.getBoundingClientRect().top - bar, bottom: full.getBoundingClientRect().bottom },
        first: first && { id: first.dataset.eventId, top: Math.round(first.getBoundingClientRect().top) },
        focus: (focus.closest('.compact') ? 'compact ' : focus.closest('.ihead') ? 'full ' : '') + (focus.dataset.action ?? focus.tagName),
        expanded: focus.getAttribute('aria-expanded'),
      };
    })()`);
  const press = async (selector) => {
    await evaluate(
      `(() => { const n = document.querySelector(${JSON.stringify(selector)}); n?.focus({ preventScroll: true }); n?.click(); })()`,
    );
    await settled();
    return header();
  };
  const focus = async (selector) => {
    await evaluate(
      `document.querySelector(${JSON.stringify(selector)})?.focus({ preventScroll: true })`,
    );
    await settled();
  };
  /** Whether the reader can see the control that has the focus. */
  const focusSeen = () =>
    evaluate(`(() => {
      const node = document.activeElement;
      if (!node.matches('a, button, summary, textarea, h1')) return false;
      const box = node.getClientRects()[0];
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })()`);
  const PAUSE = ".compact [data-action=pause]";
  const PIN = "[data-action=pin-header]";
  const UNPIN = "[data-action=unpin-header]";

  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await settled();
  const top = await header();
  await away(0);
  const end = await header();
  check(
    !top.shown &&
      end.shown &&
      end.height <= 50 &&
      end.titles === 1 &&
      [`#${ISSUE}`, base.summary.title, "Run active", "Pause"].every((t) =>
        end.text.includes(t),
      ),
    `the compact header shows at the end only: ${show({ top, end })}`,
  );
  check(
    top.page === end.page,
    `the header does not change the page height: ${show([top.page, end.page])}`,
  );

  // Pin and collapse, in the middle of the thread.
  await away(3000);
  const before = await header();
  const pinned = await press(PIN);
  check(
    pinned.pinned &&
      !pinned.shown &&
      Math.abs(pinned.full.top) <= 1 &&
      pinned.focus === "full unpin-header" &&
      pinned.expanded === "true" &&
      show(pinned.first) === show(before.first),
    `the full header can be pinned: ${show({ before, pinned })}`,
  );
  await addEntry();
  const kept = await header();
  check(
    kept.pinned && kept.focus === "full unpin-header",
    `the pin survives an update: ${show(kept)}`,
  );
  const collapsed = await press(UNPIN);
  check(
    !collapsed.pinned &&
      collapsed.shown &&
      collapsed.focus === "compact pin-header" &&
      collapsed.expanded === "false" &&
      show(collapsed.first) === show(before.first),
    `a pinned header can be collapsed: ${show({ before, collapsed })}`,
  );
  await press(PIN);
  await board();
  await go(`#/issue/${ISSUE}`, onIssue(ISSUE));
  const again = await header();
  check(
    !again.pinned && again.shown && (await place()).away <= 1,
    `a new visit starts without the pin: ${show(again)}`,
  );

  // From the waiting menu, the focus starts on a control in view.
  const choose = async () => {
    await board();
    await until("document.querySelector('.wait-chip')");
    await evaluate("document.querySelector('.wait-chip').click()");
    await until("document.querySelector('#waiting-menu .wait-item')");
    await evaluate(
      "document.querySelector('#waiting-menu .wait-item').click()",
    );
    await until(`document.querySelector('${onIssue(ISSUE)}')`);
    await settled();
  };
  await choose();
  const chosen = await header();
  check(
    chosen.shown &&
      chosen.focus === "compact pin-header" &&
      (await place()).away <= 1,
    `the waiting menu focuses a control in view: ${show(chosen)}`,
  );

  // The focus stays on the same copy of the main button.
  await away(3000);
  await focus(PAUSE);
  await addEntry();
  let now = await header();
  check(
    now.focus === "compact pause",
    `an update keeps the focus in the compact header: ${show(now)}`,
  );
  await push({
    session: null,
    run: { ...details[ISSUE].run, outcome: "paused" },
  });
  now = await header();
  check(
    now.focus === "compact resume",
    `a new main button takes the focus over: ${show(now)}`,
  );
  await push({
    session: session("idle"),
    run: { ...details[ISSUE].run, outcome: "active" },
  });
  for (const [from, to] of [
    [PAUSE, "full pause"],
    [PIN, "full H1"],
  ]) {
    await away(3000);
    await focus(from);
    await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
    await settled();
    now = await header();
    check(
      !now.shown && now.focus === to,
      `the focus leaves a hidden compact header for ${to}: ${show(now)}`,
    );
    // Only the end of the full header is in view: its controls are not.
    await away(3000);
    await focus(from);
    await evaluate(
      "window.scrollBy({ top: document.querySelector('.thread').getBoundingClientRect().top - 66, behavior: 'instant' })",
    );
    await settled();
    now = await header();
    check(
      !now.shown && now.y > 0 && (await focusSeen()),
      `the focus does not go to a control out of view: ${show(now)}`,
    );
  }

  // Keyboard focus does not hide behind the bars or move the page.
  const tab = async (modifiers = 8) => {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: "Tab",
        code: "Tab",
        windowsVirtualKeyCode: 9,
        modifiers,
      });
    await settled();
  };
  const tabToLink = async (bar) => {
    await away(0);
    await focus("#composer-input");
    for (let i = 0; i < 12; i++) {
      await tab();
      if (await evaluate(`document.activeElement.href === '${LINK}'`)) break;
    }
    return evaluate(`({
      href: document.activeElement.href,
      top: document.activeElement.getBoundingClientRect().top,
      bar: document.querySelector('${bar}')?.getBoundingClientRect().bottom,
    })`);
  };
  let link = await tabToLink(".compact");
  check(
    link.href === LINK && link.top >= link.bar,
    `a focused link is below the compact header: ${show(link)}`,
  );
  let still = await place();
  await tab();
  now = await header();
  check(
    now.focus === "compact pause" && now.y === still.y,
    `Shift+Tab into the compact header keeps the page still: ${show({ still, now })}`,
  );
  await press(PIN);
  link = await tabToLink(".is-pinned");
  check(
    link.href === LINK && link.top >= link.bar,
    `a focused link is below a pinned header: ${show(link)}`,
  );
  still = await place();
  for (let i = 0; i < 3; i++) await tab();
  now = await header();
  check(
    now.focus.startsWith("full") && now.y === still.y,
    `Shift+Tab into a pinned header keeps the page still: ${show({ still, now })}`,
  );
  await press(UNPIN);

  // A pinned header leaves room for the message box.
  await push({
    run: {
      ...details[ISSUE].run,
      reason: Array.from({ length: 30 }, (_, i) => `Reason ${i}`).join("\n"),
    },
    summary: { ...details[ISSUE].summary, title: "A long title ".repeat(12) },
  });
  for (const [width, height] of [
    [390, 664],
    [844, 390],
    [568, 320],
  ]) {
    await viewport(width, height);
    const at = `${width}x${height}`;
    await away(3000);
    now = await header();
    const narrow = await evaluate(`(() => {
      const title = document.querySelector('.compact-title');
      const shows = (n) => { const r = n?.getBoundingClientRect(); return !!r && r.width > 2 && r.height > 2; };
      return {
        cut: title?.scrollWidth > title?.clientWidth,
        dot: shows(document.querySelector('.compact .dot, .compact [class*=dot]')),
        status: shows(document.querySelector('.compact-status b')),
        phase: shows(document.querySelector('.compact-phase')),
      };
    })()`);
    check(
      now.shown &&
        now.side === 0 &&
        narrow.cut &&
        (width > 760 || (narrow.dot && !narrow.status && !narrow.phase)),
      `the compact header fits at ${at}: ${show({ now, narrow })}`,
    );
    const phone = await press(PIN);
    const box = await evaluate(
      "document.querySelector('.composer-box').getBoundingClientRect().top",
    );
    check(
      phone.pinned &&
        phone.full.bottom <= box &&
        phone.full.bottom - 56 <= height * 0.6 + 1 &&
        show(phone.first) === show(now.first),
      `a pinned header leaves the message box free at ${at}: ${show({ now, phone, box })}`,
    );
    await evaluate(
      "(() => { const b = document.querySelector('.stop-reason button'); if (b?.getAttribute('aria-expanded') === 'false') b.click(); document.querySelector('.ihead').scrollTop = 60; })()",
    );
    await addEntry();
    check(
      (await evaluate("document.querySelector('.ihead').scrollTop")) === 60,
      `an update keeps the place inside a pinned header at ${at}`,
    );
    const covered = await evaluate(`(async () => {
      const input = document.querySelector('#composer-input');
      const type = (text) => {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      document.querySelector('.ihead').scrollTop = 0;
      type('line\\n'.repeat(6));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      const box = input.getBoundingClientRect();
      const button = document.querySelector('${UNPIN}').getBoundingClientRect();
      const hit = (x, y) => document.elementFromPoint(x, y);
      const result = {
        input: hit(box.left + 9, box.top + 3) !== input,
        button: !hit(button.left + 9, button.top + 9)?.closest('${UNPIN}'),
        header:
          document.querySelector('.ihead').getBoundingClientRect().bottom -
          document.querySelector('.composer').getBoundingClientRect().top,
      };
      type('');
      return result;
    })()`);
    check(
      !covered.input && !covered.button && covered.header <= 0,
      `a long draft and a pinned header can both be used at ${at}: ${show(covered)}`,
    );
    const back = await press(UNPIN);
    check(
      show(back.first) === show(now.first),
      `collapsing keeps the thread still at ${at}: ${show({ now, back })}`,
    );
    // Here, the end of the full header is still in view after the collapse.
    await press(PIN);
    const threadTop = () =>
      evaluate(
        "Math.round(document.querySelector('.thread').getBoundingClientRect().top)",
      );
    await evaluate(
      "window.scrollBy({ top: document.querySelector('.thread').getBoundingClientRect().top - 61, behavior: 'instant' })",
    );
    await settled();
    const start = await threadTop();
    const near = await press(UNPIN);
    const stays = await threadTop();
    check(
      !near.shown && (await focusSeen()) && start === 61 && stays === 61,
      `collapsing near the first message keeps the place at ${at}: ${show({ start, stays, near })}`,
    );
  }

  // Pinning at the end keeps the last message still, with a long draft too.
  // The header then leaves the draft, a notice and the Latest button free.
  await push({ artifacts });
  const lastTop = () =>
    evaluate(
      "Math.round([...document.querySelectorAll('.thread [data-event-id], .thread [data-key]')].at(-1).getBoundingClientRect().bottom)",
    );
  const draft = (text) =>
    evaluate(`(() => {
      const input = document.querySelector('#composer-input');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  const notice = (text) =>
    evaluate(`(() => {
      const node = document.querySelector('#notice');
      node.hidden = ${!text};
      node.textContent = ${JSON.stringify(text)};
    })()`);
  /** Controls of the pinned header that no scroll inside it can bring out. */
  const hiddenControls = () =>
    evaluate(`(() => {
      const head = document.querySelector('.ihead');
      const out = [];
      for (const node of head.querySelectorAll('a, button')) {
        if (!node.getClientRects().length) continue;
        node.focus();
        node.scrollIntoView({ block: 'nearest' });
        const box = node.getClientRects()[0];
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!node.contains(hit)) out.push(node.textContent || node.dataset.action);
      }
      head.scrollTop = 0;
      return out;
    })()`);
  for (const [width, height] of [
    [390, 664],
    [844, 390],
    [568, 320],
    [320, 501],
  ]) {
    await viewport(width, height);
    const at = `${width}x${height}`;
    await draft("line\n".repeat(6));
    await away(0);
    const last = await lastTop();
    await press(PIN);
    const pinnedLast = await lastTop();
    await press(UNPIN);
    const backLast = await lastTop();
    check(
      Math.abs(last - pinnedLast) <= 1 && Math.abs(last - backLast) <= 1,
      `pinning at the end keeps the last message still at ${at}: ${show([last, pinnedLast, backLast])}`,
    );
    await away(3000);
    await press(PIN);
    const { first } = await header();
    for (const text of ["", "The agent did not take the message. ".repeat(4)]) {
      await notice(text);
      await settled();
      const lost = await hiddenControls();
      const same = (await header()).first;
      check(
        lost.length === 0 && show(same) === show(first),
        `every control of a pinned header can be reached at ${at}, notice ${!!text}: ${show({ lost, first, same })}`,
      );
    }
    await evaluate("document.querySelector('.ihead').scrollTop = 30");
    await addEntry();
    check(
      (await evaluate("document.querySelector('.ihead').scrollTop")) === 30,
      `an update keeps the place inside a shortened header at ${at}`,
    );
    // The Latest button hands the focus over to a control in view.
    await away(3000);
    await evaluate(
      "(() => { document.querySelector('.ihead').scrollTop = 9999; const b = document.querySelector('.composer .jump'); b.focus(); b.click(); })()",
    );
    await settled();
    check(
      await focusSeen(),
      `Latest gives the focus to a control in view with a pinned header at ${at}: ${show(await header())}`,
    );
    await notice("");
    await press(UNPIN);
    await draft("");
  }

  // A shortened header that grows with an update does not stop the page
  // following.
  await viewport(390, 740);
  await push({
    artifacts: [],
    summary: { ...details[ISSUE].summary, title: "Short" },
    run: {
      ...details[ISSUE].run,
      activeSince: "2026-11-19T10:00:00Z",
      reason: null,
    },
  });
  await away(3000);
  await draft("line\n".repeat(20));
  await away(0);
  await notice("The agent did not take the message. ".repeat(6));
  await settled();
  await away(0);
  await press(PIN);
  check(
    (await place()).away <= 1 &&
      (await evaluate("document.querySelector('.ihead').style.maxHeight")),
    "the message box shortens the pinned header at the end",
  );
  await push({
    artifacts,
    thread: [...details[ISSUE].thread, message("grown")],
    summary: { ...details[ISSUE].summary, title: "A long title ".repeat(12) },
    run: { ...details[ISSUE].run, reason: "A long reason.\n".repeat(30) },
  });
  at = await place();
  check(
    at.away <= 1 && at.jump === null,
    `the page follows when a pinned header grows: ${show(at)}`,
  );
  await notice("");
  await press(UNPIN);

  // The main button hands over the focus when it scrolls out of view.
  await viewport(1440, 900);
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await settled();
  await focus(".ihead .control [data-action=pause]");
  await evaluate("window.scrollBy({ top: 800, behavior: 'instant' })");
  await settled();
  now = await header();
  check(
    now.shown && now.focus === "compact pause",
    `the focus follows the main button to the compact header: ${show(now)}`,
  );
  still = now.y;
  await tab(0);
  now = await header();
  check(
    now.y >= still,
    `Tab from the compact header does not go back up: ${show({ still, now })}`,
  );

  // An update leaves the focus on the page after the skip link.
  await focus("#app");
  await push({});
  check(
    (await evaluate("document.activeElement.id")) === "app",
    "an update keeps the focus on the page itself",
  );

  // On a short issue, the title can be out of view while the end of the full
  // header is not. The next Tab must not go back to the top. It can leave
  // room for the compact header, and show a pill that was half hidden.
  await viewport(390, 664);
  await push({ thread: [message("only")], session: session("idle") });
  const forward = async (name) => {
    const from = await header();
    // An update must not lose the place either.
    await push({});
    await tab(0);
    const to = await evaluate(`(() => {
      const box = document.activeElement.getBoundingClientRect();
      return { y: Math.round(scrollY), top: box.top, bottom: box.bottom, tag: document.activeElement.tagName };
    })()`);
    check(
      !from.shown &&
        from.y > 0 &&
        Math.abs(to.y - from.y) <= 54 + 13 &&
        to.top >= 56 &&
        to.bottom <= 664,
      `Tab keeps the place on a short issue after ${name}: ${show({ from, to })}`,
    );
  };
  await choose();
  await forward("the waiting menu");
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await settled();
  await evaluate(
    "(() => { const b = document.querySelector('.composer .jump'); b.focus(); b.click(); })()",
  );
  await settled();
  await forward("Latest");

  check(exceptions.length === 0, `no page exceptions: ${show(exceptions)}`);
} finally {
  await browser?.close();
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web issue page browser regressions passed: opening at the latest message, following, counting new entries, document links, retries and the compact header.",
);
