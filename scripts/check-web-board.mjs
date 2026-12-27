// Real-browser checks for the board: CHROMIUM=/path/to/chromium node scripts/check-web-board.mjs
import assert from "node:assert/strict";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";
import { openBrowser } from "./browser-session.mjs";

const sample = await createSampleRunDataSource().snapshot();
const byNumber = (number) => sample.issues.find((i) => i.number === number);
const copies = (template, first, count) =>
  Array.from({ length: count }, (_, i) => ({
    ...template,
    number: first + i,
    title: `${template.column} issue ${first + i}`,
    status: "none",
    live: false,
    step: null,
    waitingReason: null,
    artifacts: [],
    documentLinks: [],
    pullRequests: [],
  }));
const WAITING = 900;
/** The board on the server. Tests replace it to cause an update. */
let issues = [
  ...copies(byNumber(298), 1000, 40),
  ...copies(byNumber(206), 2000, 20),
  byNumber(250),
  byNumber(276),
  byNumber(247),
  {
    ...copies(byNumber(231), WAITING, 1)[0],
    status: "waiting",
    waitingReason: "question",
  },
];
const change = (number, fields) => {
  issues = issues.map((i) => (i.number === number ? { ...i, ...fields } : i));
};
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  waitFeed: {
    subscribe(listener) {
      listener({
        kind: "waits",
        issues: [
          {
            issue: WAITING,
            title: "Waiting issue",
            wait: { reason: "question" },
            waits: [],
            since: new Date().toISOString(),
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
      syncedAt: null,
      issues,
      details: Object.fromEntries(
        issues.map((summary) => [
          String(summary.number),
          {
            ...sample.details["247"],
            summary,
            artifacts: [],
          },
        ]),
      ),
    }),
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
  /** Change one title on the server and wait until the board shows it. */
  async function update() {
    const title = `Updated ${++revision}`;
    change(2019, { title });
    await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await until(
      `[...document.querySelectorAll('.card-title')].some((n) => n.textContent === ${JSON.stringify(title)})`,
    );
    await settled();
  }
  async function key(name, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: name,
        code: name,
        windowsVirtualKeyCode: name === "ArrowRight" ? 39 : 37,
        modifiers,
      });
    await settled();
  }
  const left = () => evaluate("document.querySelector('.board').scrollLeft");
  const setLeft = async (value) => {
    await evaluate(`document.querySelector('.board').scrollLeft = ${value}`);
    await settled();
  };
  const overflow = `document.documentElement.scrollWidth - innerWidth`;

  await viewport(1440, 900);
  await until("document.querySelectorAll('.col').length === 7");

  // 1. The board fills the window, and each column scrolls its own cards.
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await viewport(width, height);
    await settled();
    const at = `${width}x${height}`;
    const fit = await evaluate(`({
      page: document.documentElement.scrollHeight - innerHeight,
      side: ${overflow},
      bottom: Math.round(document.querySelector('.board').getBoundingClientRect().bottom) - innerHeight,
      cards: document.querySelector('.cards').scrollHeight > document.querySelector('.cards').clientHeight,
    })`);
    check(
      fit.page === 0 && fit.side === 0 && fit.bottom === 0 && fit.cards,
      `the board fills the window at ${at}: ${JSON.stringify(fit)}`,
    );
  }
  await viewport(1440, 900);
  await settled();

  // 2. The arrows reach every stage.
  const arrows = `(() => {
    const hidden = (side) => document.querySelector('[data-action="board-' + side + '"]')?.hidden;
    return { left: hidden('left'), right: hidden('right') };
  })()`;
  assert.deepEqual(failures, []);
  const first = await evaluate(arrows);
  check(
    first.left === true && first.right === false,
    "only the right arrow shows at the start",
  );
  await evaluate(
    `document.querySelector('[data-action="board-right"]').focus()`,
  );
  for (let i = 0; i < 7 && !(await evaluate(arrows)).right; i++) {
    await evaluate(
      `document.querySelector('[data-action="board-right"]').click()`,
    );
    await settled();
  }
  const last = await evaluate(`(() => {
    const board = document.querySelector('.board').getBoundingClientRect();
    const col = document.querySelector('.col:last-child').getBoundingClientRect();
    return { inView: col.left >= board.left && col.right <= board.right, ...${arrows}, focus: document.activeElement.dataset.action };
  })()`);
  check(
    last.inView && last.right && !last.left && last.focus === "board-left",
    `the right arrow reaches Blocked and hands over the focus: ${JSON.stringify(last)}`,
  );

  // 3. The arrow keys move the board, but never from a field, dialog or menu.
  await setLeft(0);
  await evaluate("document.activeElement.blur()");
  await key("ArrowRight");
  const moved = await left();
  check(moved > 0, "the Right Arrow key moves the board");
  await key("ArrowLeft");
  check((await left()) < moved, "the Left Arrow key moves it back");
  await setLeft(0);
  await key("ArrowRight", 2);
  check((await left()) === 0, "Ctrl+Right does not move the board");
  await evaluate("document.querySelector('.name-chip').click()");
  await key("ArrowRight");
  check((await left()) === 0, "the arrow keys leave the name field alone");
  await evaluate("document.querySelector('#name-form .btn').focus()");
  await key("ArrowRight");
  check((await left()) === 0, "the arrow keys leave an open dialog alone");
  await evaluate("document.querySelector('[data-action=cancel-name]').click()");
  await evaluate("document.querySelector('.wait-chip').click()");
  await until("document.querySelector('.wait-menu:not([hidden])')");
  await key("ArrowRight");
  check((await left()) === 0, "the arrow keys leave the waiting menu alone");
  await evaluate("document.querySelector('.wait-chip').click()");

  // 4. An update that also moves a card keeps every position and the focus.
  const setPositions = `(() => {
    document.querySelector('.board').scrollLeft = 150;
    document.querySelector('[data-column=triage]').scrollTop = 700;
    document.querySelector('[data-column=ready]').scrollTop = 420;
  })()`;
  const positions = `({
    board: document.querySelector('.board').scrollLeft,
    triage: document.querySelector('[data-column=triage]').scrollTop,
    ready: document.querySelector('[data-column=ready]').scrollTop,
    focus: document.activeElement.getAttribute('href') ?? document.activeElement.dataset.action ?? document.activeElement.tagName,
  })`;
  await evaluate(setPositions);
  await evaluate(`(() => {
    const box = document.querySelector('[data-column=ready]').getBoundingClientRect();
    const link = [...document.querySelectorAll('[data-column=ready] .card-main')].find((a) => a.getBoundingClientRect().top > box.top + 40);
    link.focus({ preventScroll: true });
  })()`);
  await settled();
  const before = await evaluate(positions);
  change(2018, { column: "planning" });
  await update();
  const after = await evaluate(positions);
  assert.equal(before.triage, 700);
  assert.match(before.focus, /^#\/issue\/20/);
  check(
    JSON.stringify(after) === JSON.stringify(before),
    `an update keeps the board where it is: ${JSON.stringify({ before, after })}`,
  );

  // 5. A focused arrow keeps its focus.
  await evaluate(
    `document.querySelector('[data-action="board-right"]').focus()`,
  );
  await update();
  check(
    (await evaluate(positions)).focus === "board-right",
    "an update keeps the focus on an arrow",
  );

  // 6. Back from an issue, the board is where the reader left it.
  await evaluate(setPositions);
  await settled();
  const left6 = await evaluate(positions);
  await evaluate("location.hash = '#/issue/1015'");
  await until("document.querySelector('.ihead')?.dataset.issue === '1015'");
  await evaluate("window.scrollTo({ top: 500, behavior: 'instant' })");
  await settled();
  await evaluate("history.back()");
  await until("document.querySelector('.board')");
  await settled();
  const back6 = await evaluate(positions);
  check(
    back6.board === left6.board &&
      back6.triage === left6.triage &&
      back6.ready === left6.ready &&
      (await evaluate("scrollY")) === 0,
    `the board returns to its place: ${JSON.stringify({ left6, back6 })}`,
  );

  assert.deepEqual(browser.exceptions, []);
} finally {
  await browser?.close();
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web board browser regressions passed: columns fill the window, arrows and arrow keys, and positions and focus through updates and visits.",
);
