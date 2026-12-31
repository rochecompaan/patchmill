/**
 * Every update rebuilds the board. This module keeps what the reader set: the
 * scroll positions of each view and the focused control. It also moves the
 * columns sideways.
 */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** @typedef {{ left: number, columns: Map<string, number>, page: number }} Position */
/**
 * The focused control. In Rows and Queue, also its stage or section, the place
 * of that section on the board, and the place of the control among the issues of
 * the section, or -1.
 * @typedef {{ name: string, value: string, visible: number, stage: string | undefined, stageIndex: number, index: number }} Focus
 */

// Firefox can also focus the board and its columns, because they scroll.
const KEEP_FOCUS = [
  "href",
  "data-stage",
  "data-stage-heading",
  // Before the action, which every one of these buttons has.
  "data-issue-text",
  "data-place",
  "data-waiting",
  "data-action",
  "data-column",
  "data-scroller",
];

/**
 * -1 or 1 for an arrow key that should move the board, or 0. A key belongs to
 * a text field, a dialog, the waiting menu or the issue panel while the reader uses one.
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
      event.target.closest("input,textarea,select,.issue-panel")) ||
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

  /**
   * The share of a control that is in the window, its board and its column,
   * from 0 to 1.
   * @param {HTMLElement} control
   */
  function visibility(control) {
    const box = control.getBoundingClientRect();
    const frames = [
      {
        top:
          document.querySelector(".topbar")?.getBoundingClientRect().bottom ??
          0,
        bottom: window.innerHeight,
        left: 0,
        right: window.innerWidth,
      },
    ];
    for (const selector of [".board", ".cards"]) {
      const scroller = control.closest(selector);
      if (scroller) frames.push(scroller.getBoundingClientRect());
    }
    const width =
      Math.min(box.right, ...frames.map((frame) => frame.right)) -
      Math.max(box.left, ...frames.map((frame) => frame.left));
    const height =
      Math.min(box.bottom, ...frames.map((frame) => frame.bottom)) -
      Math.max(box.top, ...frames.map((frame) => frame.top));
    const area = box.width * box.height;
    return area ? (Math.max(0, width) * Math.max(0, height)) / area : 0;
  }

  /** The headings of the stages or sections. @param {HTMLElement} root */
  const headings = (root) => [
    .../** @type {NodeListOf<HTMLElement>} */ (
      root.querySelectorAll("[data-stage-heading]")
    ),
  ];

  /** @param {HTMLElement} root @returns {Focus | null} */
  function focusedControl(root) {
    const control = document.activeElement;
    if (!(control instanceof HTMLElement) || !root.contains(control))
      return null;
    for (const name of KEEP_FOCUS) {
      const value = control.getAttribute(name);
      if (!value) continue;
      const stage = control.closest(".stage, .lot");
      /** @type {HTMLElement | null | undefined} */
      const heading = stage?.querySelector("[data-stage-heading]");
      return {
        name,
        value,
        visible: visibility(control),
        stage: heading?.dataset.stageHeading,
        stageIndex: heading ? headings(root).indexOf(heading) : -1,
        index: [...(stage?.querySelectorAll(".line") ?? [])].findIndex((line) =>
          line.contains(control),
        ),
      };
    }
    return null;
  }

  /** Remember the board on screen, before a render replaces it. */
  function capture() {
    const root = boardRoot();
    if (!root) {
      // After a visit to an issue, its focus may not move the board.
      if (focus) focus.visible = 0;
      return;
    }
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

  /**
   * Put the new board where the last one of the same view was.
   * @param {readonly IssueSummary[]} issues the issues on the new board
   */
  function restore(issues) {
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
    restoreFocus(root, issues);
  }

  /**
   * The control in Rows or Queue that takes the focus from one that an update removed.
   * @param {HTMLElement} root @param {Focus} saved
   * @param {readonly IssueSummary[]} issues @returns {HTMLElement | null}
   */
  function standIn(root, { name, value, stage, stageIndex, index }, issues) {
    const issue = issues.find((i) =>
      name === "href"
        ? value === `#/issue/${i.number}`
        : (name === "data-issue-text" || name === "data-place") &&
          value === String(i.number),
    );
    // Its title, when only its button is gone. Otherwise the issue moved behind
    // a button that leads to it.
    /** @type {HTMLElement | null} */
    const more = issue
      ? (root.querySelector(`.line-title[href="#/issue/${issue.number}"]`) ??
        root.querySelector(
          `[data-holds~="${issue.number}"], [data-stage="${issue.column}"]`,
        ))
      : null;
    // A section of Queue can be gone too. Then take the one in its place.
    const all = headings(root);
    const heading =
      all.find((node) => node.dataset.stageHeading === stage) ??
      (stageIndex < 0 ? undefined : all[Math.min(stageIndex, all.length - 1)]);
    if (more || !heading) return more;
    // Otherwise stay in the stage: the issue now in that place, or the last
    // one, or the heading of an empty stage.
    const titles = [
      .../** @type {NodeListOf<HTMLElement>} */ (
        heading.closest(".stage, .lot")?.querySelectorAll(".line-title") ?? []
      ),
    ];
    const title = titles.at(Math.min(index, titles.length - 1));
    if (title && name !== "data-stage-heading") return title;
    return heading;
  }

  /** @param {HTMLElement} root @param {readonly IssueSummary[]} issues */
  function restoreFocus(root, issues) {
    const saved = focus;
    focus = null;
    // The reader can have moved on to a control outside the board.
    if (!saved || document.activeElement !== document.body) return;
    const control =
      [
        .../** @type {NodeListOf<HTMLElement>} */ (
          root.querySelectorAll("a, button, [data-column], [data-scroller]")
        ),
      ].find((node) => node.getAttribute(saved.name) === saved.value) ??
      standIn(root, saved, issues);
    const target =
      control?.hidden && saved.value.startsWith("board-")
        ? arrow(saved.value === "board-left" ? 1 : -1)
        : control;
    target?.focus({ preventScroll: true });
    // A heading, or a list that no longer scrolls, takes no focus by itself.
    if (target && document.activeElement !== target) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
    // Bring it back only when the update hid more of it.
    if (target && visibility(target) < saved.visible - 0.01)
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
  // The issue panel changes the width of the board without a window resize.
  new ResizeObserver(updateArrows).observe(mount);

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
