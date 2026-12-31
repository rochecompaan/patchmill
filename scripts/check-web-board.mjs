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
// Many labels must not push a title off its line.
issues = issues.map((i) =>
  i.number === 1001
    ? {
        ...i,
        labels: Array.from({ length: 12 }, (_, n) => ({
          name: `a-rather-long-label-name-${n}`,
          color: "#1d76db",
        })),
      }
    : i,
);
// Nor may a long word widen a column.
const LONG_WORD = "averylongidentifierwithoutanybreaks".repeat(4);
issues.push({
  ...copies(byNumber(247), 901, 1)[0],
  title: LONG_WORD,
  blockedReason: LONG_WORD,
});
issues.push({
  ...byNumber(250),
  number: 902,
  title: LONG_WORD,
  step: LONG_WORD,
});
const change = (number, fields) => {
  issues = issues.map((i) => (i.number === number ? { ...i, ...fields } : i));
};
let sendWaits;
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  waitFeed: {
    subscribe(listener) {
      sendWaits = listener;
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
  async function update(number = 2019, titles = ".card-title") {
    const title = `Updated ${++revision}`;
    change(number, { title });
    await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await until(
      `[...document.querySelectorAll('${titles}')].some((n) => n.textContent === ${JSON.stringify(title)})`,
    );
    await settled();
  }
  async function key(name, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: name,
        code: name,
        windowsVirtualKeyCode: { ArrowLeft: 37, ArrowRight: 39, Tab: 9 }[name],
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
      wide: [...document.querySelectorAll('.cards')].filter((n) => n.scrollWidth > n.clientWidth).length,
      cards: document.querySelector('.cards').scrollHeight > document.querySelector('.cards').clientHeight,
    })`);
    check(
      fit.page === 0 &&
        fit.side === 0 &&
        fit.bottom === 0 &&
        fit.wide === 0 &&
        fit.cards,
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

  // The same after a visit with the keyboard, when the issue moved meanwhile.
  /** Focus the first title that is fully in view in a column. */
  const focusIn = (column) =>
    evaluate(`(() => {
      const box = document.querySelector('[data-column=${column}]').getBoundingClientRect();
      const link = [...document.querySelectorAll('[data-column=${column}] .card-main')].find((a) => a.getBoundingClientRect().top > box.top + 40);
      link.focus({ preventScroll: true });
      return Number(link.getAttribute('href').split('/').pop());
    })()`);
  await evaluate(setPositions);
  const visited = await focusIn("triage");
  await settled();
  const left7 = await evaluate(positions);
  await evaluate("document.activeElement.click()");
  await until(
    `document.querySelector('.ihead')?.dataset.issue === '${visited}'`,
  );
  change(visited, { column: "blocked" });
  await evaluate("history.back()");
  await until(
    `document.querySelector('[data-column=blocked] [href="#/issue/${visited}"]')`,
  );
  await settled();
  const back7 = await evaluate(positions);
  check(
    back7.board === left7.board && back7.triage === left7.triage,
    `the board returns to its place when the issue moved: ${JSON.stringify({ left7, back7 })}`,
  );
  change(visited, { column: "triage" });
  await update();

  // A focused card that moves to the edge of the board comes fully into view,
  // also when the edge of the window already hid a part of it.
  for (const [width, sliver, partly] of [
    [700, 24, false],
    [320, 70, true],
  ]) {
    await viewport(width, 900);
    await evaluate(`(() => {
      const board = document.querySelector('.board');
      const next = document.querySelector('[data-column=planning]').closest('.col');
      board.scrollLeft = next.offsetLeft - board.clientWidth + ${sliver};
    })()`);
    await settled();
    const edgeOf = () =>
      evaluate(`(() => {
        const box = document.activeElement.getBoundingClientRect();
        return { href: document.activeElement.getAttribute('href'), left: box.left, right: box.right };
      })()`);
    const carried = await focusIn("ready");
    const start = await edgeOf();
    assert.equal(start.left < 0 && start.right > 0, partly);
    change(carried, { column: "planning" });
    await update();
    const edge = await edgeOf();
    check(
      edge.href === `#/issue/${carried}` &&
        edge.left >= 0 &&
        edge.right <= width,
      `a moved card with the focus is fully in view at ${width} px: ${JSON.stringify({ start, edge })}`,
    );
    change(carried, { column: "ready" });
    await update();
  }
  await viewport(1440, 900);
  await settled();

  // The reader can focus a list that scrolls. An update keeps the focus there,
  // also when the new list has too few cards to scroll.
  const focusList = (list) =>
    evaluate(`(() => {
      const list = document.querySelector('${list}');
      list.tabIndex = -1;
      list.focus({ preventScroll: true });
    })()`);
  for (const list of ["[data-column=triage]", ".board"]) {
    await focusList(list);
    await update();
    check(
      await evaluate(`document.activeElement.matches('${list}')`),
      `an update keeps the focus on ${list}`,
    );
  }
  const allIssues = issues;
  const [firstTriage] = issues.filter((i) => i.column === "triage");
  await focusList("[data-column=triage]");
  issues = issues.filter((i) => i.column !== "triage" || i === firstTriage);
  await update();
  const short = await evaluate(`(() => {
    const list = document.querySelector('[data-column=triage]');
    return { scrolls: list.scrollHeight > list.clientHeight, focused: document.activeElement === list };
  })()`);
  check(
    !short.scrolls && short.focused,
    `the focus stays on a column that stops scrolling: ${JSON.stringify(short)}`,
  );
  issues = allIssues;
  await update();
  await evaluate("document.activeElement.blur()");

  // Rows 1. The switch changes the view without a request.
  const rowsShown = "document.querySelector('[data-board-view=rows]')";
  const show = async (name) => {
    await evaluate(
      `document.querySelector('#view-switch [data-view=${name}]').click()`,
    );
    await settled();
  };
  const boardRequests = () =>
    browser.requests.filter((r) => /\/api\//.test(r.url)).length;
  assert.equal(
    await evaluate("!!document.querySelector('#view-switch')"),
    true,
    "the view switch exists",
  );
  await evaluate(setPositions);
  await settled();
  const columnsAt = await evaluate(positions);
  const requestsBefore = boardRequests();
  await show("rows");
  assert.equal(await evaluate(`!!${rowsShown}`), true, "Rows opens");
  check(
    boardRequests() === requestsBefore,
    "a change of view sends no request",
  );
  const stages = await evaluate(
    "[...document.querySelectorAll('.stage')].map((n) => n.getAttribute('aria-label'))",
  );
  check(
    JSON.stringify(stages) ===
      JSON.stringify([
        "Triage",
        "Ready",
        "Planning",
        "Planning review",
        "Implementing",
        "Code review",
        "Blocked",
      ]),
    `Rows shows the stages in board order: ${stages}`,
  );
  const pressed = `[...document.querySelectorAll('#view-switch button')].map((n) => n.getAttribute('aria-pressed')).join()`;
  check(
    (await evaluate(pressed)) === "false,true,false",
    "the switch marks Rows as active",
  );
  await send("Page.reload");
  await settled();
  await until(
    `${rowsShown} && document.querySelectorAll('.stage').length === 7`,
  );
  check(
    (await evaluate(pressed)) === "false,true,false",
    "Rows opens again after a page reload",
  );

  // Rows 2. A long stage opens, and stays open through an update.
  const triage = `(() => {
    const stage = document.querySelector('[data-stage=triage]');
    return {
      lines: stage.closest('.stage').querySelectorAll('.line').length,
      text: stage.textContent,
      expanded: stage.getAttribute('aria-expanded'),
      focused: document.activeElement === stage,
      y: Math.round(scrollY),
      top: stage.getBoundingClientRect().top,
      bottom: stage.getBoundingClientRect().bottom,
    };
  })()`;
  const toggle = async () => {
    await evaluate(
      "(() => { const b = document.querySelector('[data-stage=triage]'); b.focus({ preventScroll: true }); b.click(); })()",
    );
    await settled();
  };
  const closed = await evaluate(triage);
  check(
    closed.lines === 6 &&
      closed.text === "Show 34 more" &&
      closed.expanded === "false",
    `Triage starts with six lines: ${JSON.stringify(closed)}`,
  );
  await toggle();
  const atOnce = await evaluate(triage);
  await key("Tab");
  const next = await evaluate("document.activeElement.getAttribute('href')");
  check(
    atOnce.focused && atOnce.top === closed.top && next === "#/issue/1006",
    `the new lines follow the button, which stays in place: ${JSON.stringify({ closed, atOnce, next })}`,
  );
  await evaluate(
    "(() => { document.querySelector('[data-stage=triage]').focus({ preventScroll: true }); window.scrollTo({ top: 200, behavior: 'instant' }); })()",
  );
  await settled();
  const open = await evaluate(triage);
  check(
    open.lines === 40 &&
      open.text === "Show fewer" &&
      open.expanded === "true" &&
      open.focused &&
      open.y > 0,
    `Triage opens and keeps the focus: ${JSON.stringify(open)}`,
  );
  await update(1000, ".line-title");
  const updated = await evaluate(triage);
  check(
    JSON.stringify(updated) === JSON.stringify(open),
    `an update keeps the open stage: ${JSON.stringify({ open, updated })}`,
  );

  // Rows 3 and 4. Empty stages, and the note on a line.
  const empty = await evaluate(
    "[...document.querySelectorAll('.stage')].filter((n) => !n.querySelector('.line')).map((n) => n.querySelector('.stage-none')?.textContent)",
  );
  check(
    empty.length > 0 && empty.every((text) => text === "Nothing here"),
    `an empty stage says so: ${empty}`,
  );
  const note = (number) =>
    evaluate(
      `document.querySelector('.line-title[href="#/issue/${number}"]').closest('.line').querySelector('.line-note')?.textContent`,
    );
  assert.ok(byNumber(247).blockedReason && byNumber(250).step);
  check(
    (await note(247)) === byNumber(247).blockedReason,
    "a blocked line shows its reason",
  );
  check(
    (await note(250)) === byNumber(250).step,
    "an active line shows its step",
  );

  // Rows 5. Each view keeps its own position.
  await show("columns");
  await evaluate(setPositions);
  await settled();
  await show("rows");
  check(
    (await evaluate("Math.round(scrollY)")) === open.y,
    "Rows keeps its position while Columns is open",
  );
  await show("columns");
  const columnsAgain = await evaluate(positions);
  check(
    ["board", "triage", "ready"].every((k) => columnsAgain[k] === columnsAt[k]),
    `Columns keeps its position while Rows is open: ${JSON.stringify({ columnsAt, columnsAgain })}`,
  );
  await show("rows");
  await evaluate("location.hash = '#/issue/1015'");
  await until("document.querySelector('.ihead')?.dataset.issue === '1015'");
  // Rows 7.
  check(
    await evaluate("document.querySelector('#view-switch').hidden"),
    "the switch is hidden on an issue page",
  );
  await evaluate("history.back()");
  await until(rowsShown);
  await settled();
  check(
    (await evaluate("Math.round(scrollY)")) === open.y,
    "Rows keeps its position after a visit to an issue",
  );

  // Rows 6. The arrow keys belong to the browser here.
  await key("ArrowRight");
  check(
    (await evaluate("Math.round(scrollY)")) === open.y &&
      (await evaluate("scrollX")) === 0,
    "the arrow keys do not move Rows",
  );
  await toggle();
  const fewer = await evaluate(triage);
  check(
    fewer.lines === 6 &&
      fewer.focused &&
      fewer.top >= 56 &&
      fewer.bottom <= 900,
    `Show fewer keeps its button in view: ${JSON.stringify(fewer)}`,
  );

  // A focused issue that moves behind "Show N more" hands its focus to that button.
  await evaluate(
    `document.querySelector('.line-title[href="#/issue/2003"]').focus()`,
  );
  change(2003, { column: "triage" });
  await update(1000, ".line-title");
  const handed = await evaluate(triage);
  check(
    handed.focused && handed.lines === 6 && handed.text === "Show 35 more",
    `the focus follows an issue into a closed stage: ${JSON.stringify(handed)}`,
  );

  // A focused issue that leaves the board hands its focus to the next issue.
  await evaluate(
    `document.querySelector('.line-title[href="#/issue/2001"]').focus()`,
  );
  const gone = issues.find((i) => i.number === 2001);
  issues = issues.filter((i) => i !== gone);
  await update(1000, ".line-title");
  const heir = await evaluate("document.activeElement.getAttribute('href')");
  check(
    heir === "#/issue/2002",
    `the focus goes to the next issue when one leaves the board: ${heir}`,
  );

  // A focused "Show N more" that is no longer needed leaves the focus in its stage.
  const ready = () =>
    issues.filter((i) => i.column === "ready").map((i) => i.number);
  const leaveReady = async (count) => {
    for (const number of ready().slice(count))
      change(number, { column: "triage" });
    await update(1000, ".line-title");
  };
  await leaveReady(7);
  for (const [count, expected] of [
    [6, `#/issue/${ready()[5]}`],
    [0, "Ready0"],
  ]) {
    await leaveReady(7);
    // The button is in view, and the heading of its stage is above the window.
    await viewport(1440, 400);
    await evaluate(`(() => {
      const button = document.querySelector('[data-stage=ready]');
      button.focus({ preventScroll: true });
      window.scrollBy({ top: button.getBoundingClientRect().top - 100, behavior: 'instant' });
    })()`);
    assert.ok(
      await evaluate(
        "document.querySelector('[data-stage-heading=ready]').getBoundingClientRect().bottom < 0",
      ),
    );
    const kept = ready();
    await leaveReady(count);
    await update(1000, ".line-title"); // And it stays there.
    const focus = await evaluate(
      "document.activeElement.getAttribute('href') ?? document.activeElement.textContent",
    );
    check(
      focus === expected,
      `the focus stays in Ready with ${count} issues: ${focus.slice(0, 40)}`,
    );
    const top = await evaluate(
      "document.activeElement.getBoundingClientRect().top",
    );
    check(
      top >= 56 && top < 400,
      `the focus is in view below the top bar with ${count} issues: ${top}`,
    );
    await viewport(1440, 900);
    for (const number of kept) change(number, { column: "ready" });
    await update(1000, ".line-title");
  }

  // Rows 8 and 9. Nothing overflows with a long name and a waiting issue.
  const longName = "Wilhelmina Featherstonehaugh-Ngu";
  assert.equal(longName.length, 32);
  await evaluate(`(() => {
    document.querySelector('.name-chip').click();
    document.querySelector('#name-input').value = ${JSON.stringify(longName)};
    document.querySelector('#name-form [value=save]').click();
  })()`);
  await until("document.querySelector('.wait-chip')");
  async function checkFit(state) {
    for (const view of ["columns", "rows"]) {
      await show(view);
      for (const width of [
        320, 380, 390, 420, 421, 700, 768, 961, 1000, 1160,
      ]) {
        await viewport(width, 844);
        await settled();
        const fit = await evaluate(`(() => {
        const bar = document.querySelector('.topbar');
        const titles = [...document.querySelectorAll('.line-title')];
        return {
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          bar: bar.scrollWidth - bar.clientWidth,
          menu: (() => {
            const chip = document.querySelector('.wait-chip');
            if (!chip) return true;
            chip.click();
            const box = document.querySelector('.wait-menu:not([hidden])').getBoundingClientRect();
            document.querySelector('.wait-chip').click();
            return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
          })(),
          title: Math.min(1000, ...titles.map((n) => n.parentElement.clientWidth)),
        };
      })()`);
        check(
          fit.page === 0 && fit.bar === 0 && fit.menu && fit.title >= 180,
          `${view} with ${state} fits ${width} px: ${JSON.stringify(fit)}`,
        );
      }
    }
  }
  await checkFit("a waiting issue");
  // Without waiting issues, the top bar can offer notifications instead.
  await send("Browser.setPermission", {
    permission: { name: "notifications" },
    setting: "prompt",
  });
  sendWaits({ kind: "waits", issues: [] });
  await until("document.querySelector('.wait-notify-btn')");
  check(
    (await evaluate(
      "document.querySelector('.wait-notify-btn').getAttribute('aria-label')",
    )) === "Turn on notifications",
    "the notification button has its full name",
  );
  await checkFit("the notification button");
  await viewport(390, 844);
  await settled();
  const chip = await evaluate(
    "({ shown: document.querySelector('#me-name').getClientRects().length, name: document.querySelector('.name-chip').getAttribute('aria-label') })",
  );
  check(
    chip.shown === 0 && chip.name?.includes(longName),
    `a phone shows only the initials: ${JSON.stringify(chip)}`,
  );

  assert.deepEqual(browser.exceptions, []);
} finally {
  await browser?.close();
  await server.close();
}
assert.deepEqual(failures, []);
console.log(
  "Web board browser regressions passed: columns fill the window, arrows and arrow keys, positions and focus through updates and visits, the Rows view, and the view switch.",
);
