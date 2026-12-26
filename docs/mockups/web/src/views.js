// The three board views and their switch. The switch lives in the top bar,
// which the client never redraws, and shows only on the board.
import { el } from "web/dom.js";
import { parseRoute } from "web/state.js";
import { PROPOSED, choice, choose } from "mock/mode.js";

const VIEWS = [
  ["columns", "Columns", "M2.5 3v10M8 3v10M13.5 3v6"],
  ["rows", "Rows", "M2.5 3.5h11M2.5 8h11M2.5 12.5h11"],
  [
    "queue",
    "Queue",
    "M3.5 5.5v5M7.5 3.5h6M7.5 12.5h6M5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M5 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  ],
];
const saved = choice("view", "columns");
export let view = VIEWS.some(([id]) => id === saved) ? saved : "columns";

let changed = () => {};
/** The board on screen sets what happens after a click. */
export function onViewChange(listener) {
  changed = listener;
}

if (PROPOSED) {
  const group = el(document, "div", "view-switch");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Board view");
  const buttons = VIEWS.map(([id, name, path]) => {
    const button = el(document, "button");
    button.type = "button";
    button.dataset.view = id;
    button.title = name;
    button.setAttribute("aria-label", name);
    button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="${path}"/></svg>`;
    button.onclick = () => {
      view = id;
      choose("view", id);
      sync();
      changed();
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    return button;
  });
  const sync = () => {
    group.hidden = parseRoute(location.hash).view !== "board";
    for (const button of buttons)
      button.setAttribute("aria-pressed", String(button.dataset.view === view));
  };
  group.append(...buttons);
  document.getElementById("theme-switch").before(group);
  window.addEventListener("hashchange", sync);
  sync();
}
