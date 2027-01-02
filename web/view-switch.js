import { el, icon } from "./dom.js";
/** @typedef {import('./preferences.js').BoardView} BoardView */
/** @type {readonly (readonly [BoardView, string])[]} */
const VIEWS = [
  ["columns", "Columns"],
  ["rows", "Rows"],
  ["queue", "Queue"],
];

/**
 * The board view switch in the top bar, which a render does not replace.
 * @param {HTMLElement} root @param {{ view: BoardView, onSelect(view: BoardView): void }} options
 */
export function mountViewSwitch(root, options) {
  const doc = root.ownerDocument;
  const buttons = VIEWS.map(([view, name]) => {
    const button = el(doc, "button");
    button.type = "button";
    button.dataset.view = view;
    button.title = name;
    button.setAttribute("aria-label", name);
    button.append(icon(doc, `icon-${view}`));
    button.addEventListener("click", () => options.onSelect(view));
    return button;
  });
  root.replaceChildren(...buttons);
  /** @param {BoardView} view @param {boolean} onBoard */
  function update(view, onBoard) {
    root.hidden = !onBoard;
    for (const button of buttons)
      button.setAttribute("aria-pressed", String(button.dataset.view === view));
  }
  update(options.view, false);
  return { update };
}
