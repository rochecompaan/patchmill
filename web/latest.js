/**
 * The issue page opens at its latest message. Every update rebuilds the page:
 * this module then follows new messages for a reader at the end, and keeps the
 * place of a reader further up, with a button that leads back to the end.
 */
/** @typedef {import('../src/web/api-types.ts').IssueDetail} IssueDetail */
/** @typedef {import('./controller.js').PageState} PageState */

/** Within this distance in pixels, the reader is at the end of the page. */
const NEAR_END = 120;

/** @param {IssueDetail} detail */
export function entryCount({ thread, session }) {
  // The run record holds the entries of an ended session.
  const live = session && session.state !== "ended" ? session.entries : [];
  return thread.length + live.length;
}

/** Counts the entries that arrived since the reader was last at the end. */
export function createEntryCounter() {
  let seen = 0;
  /** @type {number | null} */ let last = null;
  return {
    /** @param {number} total @param {boolean} atEnd */
    update(total, atEnd) {
      // The total falls when a session ends: the count starts again.
      if (last === null || atEnd || total < last) seen = total;
      last = total;
      return total - seen;
    },
  };
}

/**
 * @param {HTMLElement} mount
 * @param {() => void} focusHeader takes the focus when the button goes away
 * @param {() => number} edge where the thread comes into view, below the header
 */
export function createLatest(mount, focusHeader, edge) {
  const doc = mount.ownerDocument;
  const page = doc.documentElement;
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "btn btn-sm jump";
  button.dataset.action = "latest";
  button.hidden = true;

  /**
   * One visit to an issue. It lasts through a reload, an error and a change of
   * the document in the address.
   * @type {{ issue: number, counter: ReturnType<typeof createEntryCounter>, total: number } | null}
   */
  let visit = null;
  /** Where the reader was before a render. */
  let place = { y: 0, atEnd: false, onButton: false };
  /** Whether a smooth scroll to the end is under way. */
  let jumping = false;

  const atEnd = () =>
    page.scrollHeight - window.innerHeight - window.scrollY <= NEAR_END;
  /** @param {ScrollBehavior} [behavior] */
  const toEnd = (behavior = "instant") =>
    window.scrollTo({ top: page.scrollHeight, behavior });

  function updateButton() {
    if (!visit || !button.isConnected) return;
    const end = atEnd();
    const count = visit.counter.update(visit.total, end);
    button.textContent = count ? `${count} new ↓` : "Latest ↓";
    button.classList.toggle("has-new", count > 0);
    const focused = doc.activeElement === button;
    button.hidden = end || !visit.total;
    if (focused && button.hidden) focusHeader();
  }
  window.addEventListener("scroll", updateButton, { passive: true });
  window.addEventListener("resize", updateButton);
  // An opened tool step makes the page longer without a scroll.
  new ResizeObserver(updateButton).observe(mount);
  window.addEventListener("scrollend", () => {
    jumping = false;
  });

  /** Remember the place on the issue page, before a render replaces it. */
  function capture() {
    // A loading or error page in between has no place to keep.
    if (!mount.querySelector(".ihead")) return;
    place = {
      y: window.scrollY,
      atEnd: jumping || atEnd(),
      onButton: doc.activeElement === button,
    };
  }

  /** Fonts can change the height of a page that just opened. */
  async function settle() {
    const opened = visit;
    const y = window.scrollY;
    await doc.fonts.ready;
    // Not when the reader has scrolled, or an update moved the page, since.
    if (visit !== opened || window.scrollY !== y) return;
    toEnd();
    updateButton();
  }

  /**
   * Scroll the new page.
   * @param {PageState} state
   */
  function restore({ route, status, issue: response }) {
    if (route.view !== "issue" || visit?.issue !== route.number) visit = null;
    if (route.view !== "issue" || status !== "ready" || !response) return;
    const total = entryCount(response.issue);
    // The first message replaces the issue text: the page opens again.
    const opens = !visit || (!visit.total && total > 0);
    const follows = total > 0 && place.atEnd;
    if (visit) visit.total = total;
    else visit = { issue: route.number, counter: createEntryCounter(), total };
    mount.querySelector(".composer")?.prepend(button);
    // An issue text that arrives or grows does not move the page.
    if (opens ? total : follows) toEnd();
    else window.scrollTo({ top: opens ? 0 : place.y, behavior: "instant" });
    updateButton();
    if (opens && total) void settle();
    if (!opens && place.onButton && doc.activeElement === doc.body) {
      if (button.hidden) focusHeader();
      else button.focus({ preventScroll: true });
    }
  }

  /**
   * Run a change of the page width. A reader at the end stays there, and for
   * others the first entry in view stays where it is below the header.
   * @param {() => void} change
   */
  function keep(change) {
    // A reader at the top stays there, but a page that fits keeps its end.
    const fits = page.scrollHeight <= window.innerHeight;
    if (!visit?.total || (!window.scrollY && !fits)) return change();
    const end = jumping || atEnd();
    const top = edge();
    const entry = [...mount.querySelectorAll(".thread [data-event-id]")].find(
      (node) => node.getBoundingClientRect().bottom > top,
    );
    const before = (entry?.getBoundingClientRect().top ?? 0) - top;
    change();
    if (end) toEnd();
    else if (entry)
      window.scrollBy({
        top: entry.getBoundingClientRect().top - edge() - before,
        behavior: "instant",
      });
    updateButton();
  }

  /** Go to the end, for the button. */
  function jump() {
    // Without the scrollend event, nothing would tell when the reader stops it.
    const smooth =
      "onscrollend" in window &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    jumping = smooth;
    toEnd(smooth ? "smooth" : "instant");
  }

  return { capture, restore, keep, jump };
}
