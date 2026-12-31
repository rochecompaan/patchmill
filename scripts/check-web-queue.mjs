// Real-browser checks for the Queue view: CHROMIUM=/path/to/chromium node scripts/check-web-queue.mjs
import assert from "node:assert/strict";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { buildBoardQueue } from "../src/web/board-queue.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";
import { openBrowser } from "./browser-session.mjs";

const sample = await createSampleRunDataSource().snapshot();
const byNumber = (number) => sample.issues.find((i) => i.number === number);
const LONG_WORD = "averylongidentifierwithoutanybreaks".repeat(4);
const FLAWS = "Bugs and retro";
const MARKUP = "<b>x</b>";

/** The data on the server. Tests replace it to cause an update. */
const items = new Map();
const add = (summary, status, fields = {}) =>
  items.set(summary.number, {
    summary,
    issue: {
      number: summary.number,
      title: summary.title,
      body: "",
      labels: [],
      state: "open",
      url: summary.url,
      author: "a",
      createdAt: new Date(summary.number * 1e6).toISOString(),
      comments: [],
      status,
      milestone: null,
      ...fields,
    },
    openBlockers: 0,
  });
const plain = (number, column, title = `Issue ${number}`) => ({
  ...byNumber(206),
  number,
  title,
  column,
  status: "none",
  live: false,
  step: null,
  blockedReason: null,
  waitingReason: null,
  artifacts: [],
  documentLinks: [],
  pullRequests: [],
});
const milestone = {
  title: "M1: One",
  state: "open",
  dueOn: null,
  closedIssues: 3,
};
// Running, blocked, and stopped with a question.
add(byNumber(250), "inProgress");
add(byNumber(247), "inProgress");
const STOPPED = 903;
add(
  {
    ...byNumber(247),
    number: STOPPED,
    title: "Stopped with a question",
    blockedReason: "The run needs attention.",
  },
  "needsInfo",
);
for (let n = 1000; n < 1040; n++)
  add(plain(n, "ready"), "ready", n >= 1003 ? { milestone } : {});
const LONG = 1040;
add(plain(LONG, "ready", LONG_WORD), "ready");
for (const n of [2000, 2001]) add(plain(n, "triage"), "untriaged");
add(plain(2002, "triage"), "needsInfo");

const groups = new Map();
for (const n of items.keys())
  if (n < 1003 && n >= 1000) groups.set(n, FLAWS);
  else if (n >= 1003 && n < 1040) groups.set(n, milestone.title);
groups.set(LONG, LONG_WORD);
groups.set(2000, FLAWS);
groups.set(2001, FLAWS);
groups.set(2002, MARKUP);
let order = [...items.keys()].filter((n) => n >= 1000 && n < 2000);
let note = null;
let pending = false;
let delay = 0;
const reason = (n) => (n === LONG ? LONG_WORD : `reason of ${n}`);

const snapshot = () => ({
  ...sample,
  syncedAt: null,
  issues: [...items.values()].map(({ summary }) => summary),
  details: Object.fromEntries(
    [...items.values()].map(({ summary }) => [
      String(summary.number),
      { ...sample.details["247"], summary, artifacts: [] },
    ]),
  ),
});
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  source: {
    snapshot: async () => snapshot(),
    async queue() {
      if (delay) await new Promise((done) => setTimeout(done, delay));
      return {
        snapshot: snapshot(),
        queue: buildBoardQueue([...items.values()], {
          ranked: order.map((n) => ({
            issue: items.get(n).issue,
            reason: reason(n),
            ...(groups.has(n) ? { group: groups.get(n) } : {}),
          })),
          groups,
          groupOrder: [FLAWS, milestone.title, LONG_WORD, MARKUP],
          note,
          pending,
          nextKnown: true,
        }),
      };
    },
  },
});
const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};
let browser;
try {
  browser = await openBrowser(server.url);
  const { evaluate, until, send, viewport } = browser;
  const settled = () =>
    evaluate(
      "new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,30))))",
    );
  let revision = 0;
  /** Refresh the page as a return to its tab does, and wait for the new data. */
  async function update() {
    const title = `Updated ${++revision}`;
    const item = items.get(250);
    items.set(250, { ...item, summary: { ...item.summary, title } });
    await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await until(
      `[...document.querySelectorAll('.line-title')].some((n) => n.textContent === ${JSON.stringify(title)})`,
    );
    await settled();
  }
  async function press(key, text) {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: key,
      windowsVirtualKeyCode: { Enter: 13 }[key],
      ...(text ? { text } : {}),
    });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key });
    await settled();
  }
  const show = async (view) => {
    await evaluate(
      `document.querySelector('#view-switch [data-view=${view}]').click()`,
    );
    await settled();
  };
  const row = (n) => `document.querySelector('[data-issue-card="${n}"]')`;
  const notes = (n) =>
    evaluate(
      `[...${row(n)}.querySelectorAll('.line-note')].map((x) => x.textContent)`,
    );
  const same = (actual, expected, message) =>
    check(
      JSON.stringify(actual) === JSON.stringify(expected),
      `${message}: ${JSON.stringify(actual)}`,
    );
  const focus = () =>
    evaluate(
      "(() => { const a = document.activeElement; return a.getAttribute('href') ?? a.dataset.place ?? a.dataset.waiting ?? a.dataset.stageHeading ?? a.tagName; })()",
    );
  const headings = () =>
    evaluate(
      "[...document.querySelectorAll('.lot-title')].map((n) => n.textContent)",
    );

  await viewport(1280, 900);
  await until("document.querySelectorAll('.col').length === 7");

  // 1. The view loads, says so meanwhile, and the browser remembers it.
  delay = 1000;
  await show("queue");
  check(
    (await evaluate("document.querySelector('.board-shell').textContent")) ===
      "Loading the queue…",
    "the page says that the queue loads",
  );
  await until("document.querySelector('.queue')");
  await send("Page.reload");
  await settled();
  await until(
    "document.querySelector('.empty h1')?.textContent === 'Loading the queue…'",
  );
  delay = 0;
  await until("document.querySelector('.queue .line')");
  same(
    await evaluate(
      "[...document.querySelectorAll('#view-switch button')].map((n) => n.getAttribute('aria-pressed'))",
    ),
    ["false", "false", "true"],
    "Queue opens again after a reload",
  );
  const HELD = `document.querySelector('[data-waiting="1:${FLAWS}"]')`;
  same(
    await evaluate(
      `[${HELD}.textContent, ${HELD}.getAttribute('aria-expanded')]`,
    ),
    ["2 not ready to start", "false"],
    "the waiting issues are behind a button",
  );
  await evaluate(`${HELD}.click()`);
  await settled();
  const lines = await evaluate(
    "[...document.querySelectorAll('[data-issue-card]')].map((n) => Number(n.dataset.issueCard))",
  );
  same(
    lines.toSorted((a, b) => a - b),
    [...items.keys()].toSorted((a, b) => a - b),
    "each issue has one line",
  );
  same(await notes(2000), ["waits for triage"], "a waiting line says why");
  await update();
  check(
    (await evaluate(`${HELD}.getAttribute('aria-expanded')`)) === "true",
    "an update keeps the waiting list open",
  );
  await evaluate(`${HELD}.click()`);
  await settled();

  // 2. Sections, places and reasons.
  same(
    await headings(),
    ["In progress", FLAWS, milestone.title, LONG_WORD, MARKUP],
    "the headings follow the queue, as plain text",
  );
  same(
    await evaluate(
      "[...document.querySelectorAll('.progress-text > span')].map((n) => n.textContent)",
    ),
    ["3 closed", "37 ready"],
    "a milestone shows its progress",
  );
  same(await notes(1000), ["Starts next: reason of 1000"], "the next issue");
  check(
    await evaluate(`!${row(1000)}.querySelector('button.place')`),
    "the place of the next issue is plain text",
  );
  const place = (n) => `document.querySelector('[data-place="${n}"]')`;
  const placeState = (n) =>
    evaluate(
      `[${place(n)}.getAttribute('aria-label'), ${place(n)}.getAttribute('aria-expanded')]`,
    );
  same(
    await placeState(1002),
    ["Place 3: reason of 1002", "false"],
    "a place names its reason",
  );
  await evaluate(`${place(1002)}.focus()`);
  await press("Enter", "\r");
  same(await notes(1002), ["reason of 1002"], "Enter opens the reason");
  await update();
  same(
    [...(await placeState(1002)), await focus()],
    ["Place 3: reason of 1002", "true", "1002"],
    "an update keeps the reason open and the focus on its place",
  );
  const size = await evaluate(
    `(() => { const b = ${place(1002)}.getBoundingClientRect(); return Math.min(b.width, b.height); })()`,
  );
  check(size >= 24, `a place is at least 24 px: ${size}`);

  // 3. Started issues.
  same(
    await notes(250),
    [byNumber(250).step],
    "a running issue shows its step",
  );
  same(
    await notes(247),
    [byNumber(247).blockedReason],
    "a blocked issue shows its stop reason",
  );
  same(
    await notes(STOPPED),
    ["The run needs attention.", "waits for an answer"],
    "a stopped issue shows its stop reason and what it waits for",
  );
  same(
    await evaluate(
      "[...document.querySelector('.lot').querySelectorAll('[data-issue-card]')].map((n) => Number(n.dataset.issueCard))",
    ),
    [247, 250, STOPPED],
    "started issues are above the queue",
  );

  // 4. Updates keep the position and the focus.
  await evaluate(`(() => {
    const link = ${row(1020)}.querySelector('.line-title');
    link.focus({ preventScroll: true });
    window.scrollTo({ top: link.getBoundingClientRect().top + scrollY - 400, behavior: 'instant' });
  })()`);
  await settled();
  const y = await evaluate("scrollY");
  assert.ok(y > 0);
  const first = order;
  order = [
    ...order.slice(0, 5),
    1021,
    ...order.slice(5).filter((n) => n !== 1021),
  ];
  await update();
  same(
    [await evaluate("scrollY"), await focus()],
    [y, "#/issue/1020"],
    "a new order keeps the scroll position and the focus",
  );
  order = first;
  await update();

  // The focused issue leaves the board: the line in its place takes the focus.
  const gone = items.get(1020);
  items.delete(1020);
  order = first.filter((n) => n !== 1020);
  await update();
  same(await focus(), "#/issue/1021", "the focus goes to the next line");
  items.set(1020, gone);
  order = first;
  await update();

  // The focused place becomes the next one, which has no button.
  await evaluate(`${place(1001)}.focus()`);
  order = [1001, 1000, ...first.slice(2)];
  await update();
  same(await focus(), "#/issue/1001", "the focus goes to the title");
  order = first;
  await update();

  // The focused issue moves into a closed waiting list.
  await evaluate(`${row(1001)}.querySelector('.line-title').focus()`);
  order = first.filter((n) => n !== 1001);
  items.set(1001, { ...items.get(1001), openBlockers: 2 });
  await update();
  same(await focus(), `1:${FLAWS}`, "the focus goes to the button of the list");
  await evaluate(`${HELD}.click()`);
  await settled();
  same(await notes(1001), ["waits for 2 other issues"], "the wait of 1001");
  await evaluate(`${HELD}.click()`);
  items.set(1001, { ...items.get(1001), openBlockers: 0 });
  order = first;
  await update();

  // The only issue of a section leaves: the section in its place takes the focus.
  await evaluate(`${row(LONG)}.querySelector('.line-title').focus()`);
  const last = items.get(LONG);
  items.delete(LONG);
  order = first.filter((n) => n !== LONG);
  await update();
  same(await focus(), "#/issue/2002", "the focus goes to the next section");
  items.set(LONG, last);
  order = first;

  // 5. A started issue can be the next one, and the note shows.
  note = "The control plane starts the oldest ready issue first.";
  order = [247, ...first];
  await update();
  same(
    await notes(247),
    [byNumber(247).blockedReason, "Resumes next: reason of 247"],
    "a started next issue resumes",
  );
  same(
    await evaluate("document.querySelector('.queue-note').textContent"),
    note,
    "the note",
  );
  check(
    (await placeState(1000))[0] === "Place 2: reason of 1000",
    "the queue below starts at place 2",
  );
  note = null;
  order = first;

  // 6. A pending answer is followed by the final one without a refresh.
  pending = true;
  await update();
  pending = false;
  order = [1002, 1000, 1001, ...first.slice(3)];
  await until(`${row(1002)}.classList.contains('is-next')`);
  order = first;
  await update();

  // 7. The issue panel.
  await evaluate(`${row(1000)}.querySelector('[data-issue-text]').focus()`);
  await evaluate("document.activeElement.click()");
  await until("document.querySelector('.issue-panel')");
  await settled();
  check(
    (
      await evaluate("document.querySelector('.issue-panel').textContent")
    ).includes("1000"),
    "the Issue button opens the panel of its issue",
  );
  await evaluate(
    "document.querySelector('[data-action=close-issue-text]').click()",
  );
  await settled();
  check(
    await evaluate(
      "!document.querySelector('.issue-panel') && document.activeElement.dataset.issueText === '1000'",
    ),
    "a closed panel gives the focus back",
  );

  // A visit to another view keeps the scroll position, also while Queue loads.
  await evaluate("window.scrollTo({ top: 400, behavior: 'instant' })");
  await show("rows");
  await until("document.querySelector('.stage')");
  await until("document.querySelector('.queue') === null");
  await update();
  delay = 300;
  await show("queue");
  await until("document.querySelector('.queue')");
  await settled();
  delay = 0;
  same(await evaluate("scrollY"), 400, "Queue opens where the reader left it");

  // 8. No width scrolls sideways, also with long words and an open reason.
  await evaluate(`${place(LONG)}.click()`);
  await evaluate(`${HELD}.click()`);
  // 305 is a window of 320 with a scrollbar.
  const widths = [305, 320, 390, 760, 1000, 1101, 1280];
  for (const [width, panel] of [
    ...widths.map((width) => [width, false]),
    [1101, true],
    [1280, true],
  ]) {
    await viewport(width, 844);
    if (panel && !(await evaluate("document.querySelector('.issue-panel')")))
      await evaluate(`${row(1000)}.querySelector('[data-issue-text]').click()`);
    await settled();
    const fit = await evaluate(`(() => {
      const bar = document.querySelector('.topbar');
      const cut = (n) => n.scrollWidth > n.clientWidth;
      return {
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        bar: bar.scrollWidth - bar.clientWidth,
        name: (() => {
          const chip = bar.querySelector('.name-chip').getBoundingClientRect();
          const initials = bar.querySelector('#me-initials').getBoundingClientRect();
          return Math.round(chip.right - initials.right);
        })(),
        heads: [...document.querySelectorAll('.lot-head')].filter(cut).length,
        notes: [...document.querySelectorAll('.line-note')].filter(cut).length,
        out: [...document.querySelectorAll('.line > *')].filter((n) => n.getBoundingClientRect().right > innerWidth - ${panel ? 480 : 0}).length,
        title: Math.min(...[...document.querySelectorAll('.line-main')].map((n) => n.clientWidth)),
      };
    })()`);
    check(
      fit.page === 0 &&
        fit.bar <= 0 &&
        fit.name >= 0 &&
        !fit.heads &&
        !fit.notes &&
        !fit.out &&
        fit.title >= 180,
      `Queue fits ${width} px${panel ? " beside the panel" : ""}: ${JSON.stringify(fit)}`,
    );
  }
  await evaluate(
    "document.querySelector('[data-action=close-issue-text]').click()",
  );
  await settled();

  // The top bar fits a desktop window of each width, with its scrollbar.
  const tight = [];
  for (let width = 320; width <= 1200; width += width < 700 ? 5 : 50) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 844,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const spare = await evaluate(`(() => {
      const right = (n) => document.querySelector(n).getBoundingClientRect().right;
      return Math.min(
        right('.name-chip') - right('#me-initials'),
        document.documentElement.clientWidth - right('.name-chip'),
      );
    })()`);
    if (spare < 0) tight.push([width, spare]);
  }
  check(!tight.length, `the top bar is too narrow: ${JSON.stringify(tight)}`);

  // 9. The other views still work, and do not ask for the queue.
  await viewport(1280, 900);
  const asked = () =>
    browser.requests.filter((r) => r.url.endsWith("/api/queue")).length;
  await show("rows");
  const before = asked();
  await update();
  check(
    asked() === before &&
      (await evaluate("document.querySelectorAll('.stage').length")) === 7,
    "Rows shows and does not ask for the queue",
  );
  assert.deepEqual(browser.exceptions, []);
} finally {
  await browser?.close();
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web queue browser checks passed: order, sections, reasons, started and waiting issues, focus and scroll through updates, the issue panel, and widths.",
);
