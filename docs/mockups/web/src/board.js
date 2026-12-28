// The board: the client's own views, plus the proposed Queue view.
import { el } from "web/dom.js";
import { renderBoard as currentBoard } from "web/board.js";
import { PROPOSED } from "mock/mode.js";
import { renderQueue } from "mock/queue.js";

export function renderBoard(doc, board, options) {
  if (PROPOSED && options.view === "queue") {
    const root = el(doc, "section", "board-shell");
    root.dataset.boardView = "queue";
    root.setAttribute("aria-label", "Issues");
    root.append(renderQueue(doc, board));
    return root;
  }
  return currentBoard(doc, board, options);
}
