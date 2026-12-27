/**
 * Every update rebuilds the board. This module keeps what the reader set: the
 * scroll positions of each view and the focused control. It also moves the
 * columns sideways.
 */
/** @typedef {{ left: number, columns: Map<string, number>, page: number }} Position */
/** @typedef {{ name: string, value: string, visible: boolean }} Focus */

const KEEP_FOCUS = ["href", "data-stage", "data-stage-heading", "data-action"];

/**
 * -1 or 1 for an arrow key that should move the board, or 0. A key belongs to
 * a text field, a dialog or the waiting menu while the reader uses one.
 * @param {KeyboardEvent} event @returns {-1 | 0 | 1}
 */
export function boardKeyDirection(event) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return 0;
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.target instanceof Element &&
      event.target.closest("input,textarea,select")) ||
    document.querySelector("dialog[open], .wait-menu:not([hidden])")
  )
    return 0;
  return event.key === "ArrowLeft" ? -1 : 1;
}

/** @param {HTMLElement} mount */
export function createBoardPosition(mount) {
  /** @type {Map<string, Position>} */ const positions = new Map();
  /** @type {Focus | null} */ let focus = null;

  /** @returns {HTMLElement | null} */
  const boardRoot = () => mount.querySelector("[data-board-view]");
  /** @returns {HTMLElement | null} */
  const columnsBoard = () => mount.querySelector(".board");
  /** @param {-1 | 1} direction @returns {HTMLButtonElement | null} */
  const arrow = (direction) =>
    mount.querySelector(
      `[data-action="board-${direction < 0 ? "left" : "right"}"]`,
    );

  /** Whether any part of a control is in the window, its board and its column. @param {HTMLElement} control */
  function isVisible(control) {
    const box = control.getBoundingClientRect();
    const topbar =
      document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
    if (box.bottom <= topbar || box.top >= window.innerHeight) return false;
    return [control.closest(".board"), control.closest(".cards")].every(
      (scroller) => {
        if (!scroller) return true;
        const frame = scroller.getBoundingClientRect();
        return (
          box.right > frame.left &&
          box.left < frame.right &&
          box.bottom > frame.top &&
          box.top < frame.bottom
        );
      },
    );
  }

  /** @param {HTMLElement} root @returns {Focus | null} */
  function focusedControl(root) {
    const control = document.activeElement;
    if (!(control instanceof HTMLElement) || !root.contains(control))
      return null;
    for (const name of KEEP_FOCUS) {
      const value = control.getAttribute(name);
      if (value) return { name, value, visible: isVisible(control) };
    }
    return null;
  }

  /** Remember the board on screen, before a render replaces it. */
  function capture() {
    const root = boardRoot();
    if (!root) return;
    positions.set(root.dataset.boardView ?? "", {
      left: columnsBoard()?.scrollLeft ?? 0,
      columns: new Map(
        [
          .../** @type {NodeListOf<HTMLElement>} */ (
            root.querySelectorAll("[data-column]")
          ),
        ].map((node) => [node.dataset.column ?? "", node.scrollTop]),
      ),
      page: window.scrollY,
    });
    focus = focusedControl(root);
  }

  /** Put the new board where the last one of the same view was. */
  function restore() {
    const root = boardRoot();
    if (!root) return;
    const at = positions.get(root.dataset.boardView ?? "");
    const board = columnsBoard();
    if (board) {
      board.scrollLeft = at?.left ?? 0;
      for (const node of /** @type {NodeListOf<HTMLElement>} */ (
        board.querySelectorAll("[data-column]")
      ))
        node.scrollTop = at?.columns.get(node.dataset.column ?? "") ?? 0;
      board.addEventListener("scroll", updateArrows, { passive: true });
    }
    window.scrollTo({ top: at?.page ?? 0, behavior: "instant" });
    updateArrows();
    restoreFocus(root);
  }

  /**
   * The control in Rows that takes the focus from one that an update removed.
   * @param {HTMLElement} root @param {Focus} saved @returns {HTMLElement | null}
   */
  function standIn(root, { name, value }) {
    // An issue that moved behind "Show N more": the button leads to it.
    const issue = name === "href" && value.match(/^#\/issue\/(\d+)$/)?.[1];
    if (issue) return root.querySelector(`.more[data-hides~="${issue}"]`);
    if (!name.startsWith("data-stage")) return null;
    /** @type {HTMLElement | null} */
    const heading = root.querySelector(`[data-stage-heading="${value}"]`);
    if (!heading) return null;
    // The stage no longer needs its button: its last issue, or its heading.
    /** @type {NodeListOf<HTMLElement> | undefined} */
    const titles = heading.closest(".stage")?.querySelectorAll(".line-title");
    if (name === "data-stage" && titles?.length)
      return titles[titles.length - 1] ?? null;
    heading.tabIndex = -1;
    return heading;
  }

  /** @param {HTMLElement} root */
  function restoreFocus(root) {
    const saved = focus;
    focus = null;
    // The reader can have moved on to a control outside the board.
    if (!saved || document.activeElement !== document.body) return;
    const control =
      [
        .../** @type {NodeListOf<HTMLElement>} */ (
          root.querySelectorAll(`a, button`)
        ),
      ].find((node) => node.getAttribute(saved.name) === saved.value) ??
      standIn(root, saved);
    const target =
      control?.hidden && saved.value.startsWith("board-")
        ? arrow(saved.value === "board-left" ? 1 : -1)
        : control;
    target?.focus({ preventScroll: true });
    if (target && saved.visible && !isVisible(target))
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /** Show an arrow only when there is more of the board on its side. */
  function updateArrows() {
    const board = columnsBoard();
    const left = arrow(-1),
      right = arrow(1);
    if (!board || !left || !right) return;
    const focused = document.activeElement;
    left.hidden = board.scrollLeft < 8;
    right.hidden = board.scrollLeft + board.clientWidth > board.scrollWidth - 8;
    if (focused === left && left.hidden) right.focus({ preventScroll: true });
    if (focused === right && right.hidden) left.focus({ preventScroll: true });
  }
  window.addEventListener("resize", updateArrows);

  /** Move by the whole columns in view, less one. @param {-1 | 1} direction */
  function move(direction) {
    const board = columnsBoard();
    const [first, second] = board?.querySelectorAll(".col") ?? [];
    if (
      !board ||
      !(first instanceof HTMLElement) ||
      !(second instanceof HTMLElement)
    )
      return;
    const width = second.offsetLeft - first.offsetLeft;
    const count = Math.max(1, Math.floor(board.clientWidth / width) - 1);
    board.scrollBy({
      left: direction * width * count,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }

  return { capture, restore, move };
}
