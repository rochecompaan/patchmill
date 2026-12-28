// The board: the client's own views, plus the proposed Queue view and the
// buttons that open the side panel.
import { el } from "web/dom.js";
import { renderBoard as currentBoard } from "web/board.js";
import { PROPOSED } from "mock/mode.js";
import { peekButton, peeked } from "mock/peek.js";
import { renderQueue } from "mock/queue.js";

export function renderBoard(doc, board, options) {
  if (!PROPOSED) return currentBoard(doc, board, options);
  if (options.view === "queue") {
    const root = el(doc, "section", "board-shell");
    root.dataset.boardView = "queue";
    root.setAttribute("aria-label", "Issues");
    root.append(renderQueue(doc, board));
    return root;
  }
  const root = currentBoard(doc, board, options);
  for (const node of root.querySelectorAll(".card, .line")) {
    const number = Number(
      node.querySelector(".card-main, .line-title").hash.split("/").pop(),
    );
    node.dataset.issueCard = String(number);
    node.classList.toggle("is-peeked", number === peeked);
    if (node.matches(".line")) {
      node.append(peekButton(doc, number));
      continue;
    }
    let links = node.querySelector(".card-links");
    if (!links) {
      links = el(doc, "div", "card-row card-links");
      node.append(links);
    }
    links.prepend(peekButton(doc, number, "link"));
  }
  return root;
}
