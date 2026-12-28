import { el } from "./dom.js";
import { PHASES } from "./state.js";
/**
 * The full issue header scrolls away with the page. This one line then takes
 * its place. It lies over the thread and takes no space, so it never moves the
 * messages. The reader can pin the full header instead.
 */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */

/** @param {Document} doc @param {boolean} open */
function toggle(doc, open) {
  const button = el(doc, "button", "header-toggle");
  const text = open ? "Collapse the header" : "Show the full header";
  button.type = "button";
  button.dataset.action = open ? "unpin-header" : "pin-header";
  button.setAttribute("aria-label", text);
  button.setAttribute("aria-expanded", String(open));
  button.title = text;
  return button;
}

/**
 * Add the collapse button to the full header, and make the compact one.
 * @param {Document} doc @param {IssueSummary} issue @param {HTMLElement} header
 */
export function renderCompactHeader(doc, issue, header) {
  header.querySelector(".ihead-top")?.append(toggle(doc, true));
  const slot = el(doc, "div", "compact-slot"),
    compact = el(doc, "div", "compact"),
    inner = el(doc, "div", "compact-inner"),
    title = el(doc, "span", "compact-title");
  compact.inert = true;
  title.append(el(doc, "span", "inum", `#${issue.number}`), issue.title);
  title.title = issue.title;
  inner.append(toggle(doc, false), title);
  const phase = PHASES.find((p) => p.id === issue.phase);
  if (phase) inner.append(el(doc, "span", "compact-phase", phase.label));
  const status = header.querySelector(".meta-item")?.cloneNode(true);
  if (status instanceof HTMLElement) {
    status.classList.add("compact-status");
    inner.append(status);
  }
  const main = header.querySelector(".control [data-action]")?.cloneNode(true);
  if (main instanceof HTMLElement) {
    main.classList.add("btn-sm");
    inner.append(main);
  }
  compact.append(inner);
  slot.append(compact);
  return slot;
}

/** The Latest button floats this far above the composer, with some space. */
const ABOVE_COMPOSER = 32;
/** The row with the collapse button always stays in view. */
const MIN_PINNED = 48;

/**
 * Focus the thread. The next Tab goes to its first control, not to the top of
 * the page.
 * @param {HTMLElement} thread
 */
export function focusThread(thread) {
  thread.tabIndex = -1;
  thread.focus({ preventScroll: true });
}

/** @param {HTMLElement} mount */
export function createCompactHeader(mount) {
  const doc = mount.ownerDocument;
  let shown = false;
  let pinned = false;
  /** The part of a pinned header that the composer would cover. */
  let covered = 0;
  let height = 0;
  /** @type {HTMLElement | null} */ let composer = null;
  const composerSize = new ResizeObserver(() => fit());

  /** @param {string} selector @returns {HTMLElement | null} */
  const find = (selector) => mount.querySelector(selector);

  /** Put the last known state on new elements, before the focus returns. */
  function carry() {
    find(".ihead")?.classList.toggle("is-pinned", pinned);
    shorten();
    const compact = find(".compact");
    if (!compact) return;
    compact.classList.toggle("is-shown", shown);
    compact.inert = !shown;
  }

  /** A margin replaces what the header loses, so the thread does not move. */
  function shorten() {
    const header = find(".ihead");
    if (!header) return;
    const cut = pinned && covered > 0;
    header.style.maxHeight = cut ? `${height - covered}px` : "";
    header.style.marginBottom = cut ? `${covered}px` : "";
  }

  /** Make a pinned header end above the composer, which grows with a draft. */
  function fit() {
    const header = find(".ihead");
    if (!header || !pinned) return;
    const at = header.scrollTop;
    covered = 0;
    shorten();
    height = header.getBoundingClientRect().height;
    const room =
      window.innerHeight -
      (composer?.offsetHeight ?? 0) -
      ABOVE_COMPOSER -
      barBottom();
    covered = Math.max(0, height - Math.max(room, MIN_PINNED));
    shorten();
    header.scrollTop = at;
  }

  const barBottom = () =>
    doc.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;

  /**
   * Focus a control of the full header, or its title, without a scroll. When
   * that is out of view, the thread takes the focus.
   * @param {HTMLElement | null} [control]
   */
  function focusFull(control) {
    const title = find(".ihead h1");
    if (title) title.tabIndex = -1;
    const target = control ?? title;
    const top = target?.getBoundingClientRect().top ?? -1;
    const inView = top >= barBottom() && top < window.innerHeight;
    const thread = find(".thread");
    if (inView && target) target.focus({ preventScroll: true });
    else if (thread) focusThread(thread);
    else mount.focus({ preventScroll: true });
  }

  /** Focus the button of the header on screen, or else the full header. */
  function focus() {
    const button = find(
      ".is-shown [data-action=pin-header], .is-pinned [data-action=unpin-header]",
    );
    if (button) button.focus({ preventScroll: true });
    else focusFull();
  }

  /** Show the compact header when the full one is out of view. */
  function sync() {
    const slot = find(".compact-slot");
    if (!slot) return;
    const current = find(".composer");
    if (current !== composer) {
      composerSize.disconnect();
      composer = current;
      if (composer) composerSize.observe(composer);
      fit();
    }
    const next =
      !pinned &&
      window.scrollY > 0 &&
      slot.getBoundingClientRect().top <= barBottom() + 1;
    if (next === shown) return;
    const focused = doc.activeElement?.closest(".compact [data-action]");
    shown = next;
    carry();
    if (shown || !focused) return;
    // The compact header held the focus: go to the same control above.
    focusFull(
      find(
        `.ihead .control [data-action="${focused.getAttribute("data-action")}"]`,
      ),
    );
  }

  /** @param {boolean} on */
  function pin(on) {
    const thread = find(".thread");
    const top = thread?.getBoundingClientRect().top ?? 0;
    pinned = on;
    if (on) shown = false;
    carry();
    fit();
    // A pinned header can be lower than the full one. Keep the messages still.
    const moved = (thread?.getBoundingClientRect().top ?? 0) - top;
    if (moved) window.scrollBy({ top: moved, behavior: "instant" });
    sync();
    focus();
  }

  window.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", () => {
    fit();
    sync();
  });

  return {
    carry,
    sync,
    pin,
    focus,
    /** The next page is a new visit. */
    reset() {
      shown = false;
      pinned = false;
    },
  };
}
