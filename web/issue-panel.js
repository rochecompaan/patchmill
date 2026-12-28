import { el, externalLink } from "./dom.js";
import { renderLabel } from "./labels.js";
import { renderIssueText } from "./issue-text.js";
/**
 * The side panel with the text and comments of one issue. It is outside #app,
 * so an update of the page does not close it or move its scroll position.
 */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** @typedef {import('./issue-texts.js').TextState} TextState */
/** @typedef {{ root: HTMLElement, number: number, title: HTMLElement, labels: HTMLElement, link: HTMLElement, body: HTMLElement, drawn: TextState | null }} Panel */

/** The panel then covers the whole page. The styles use the same width. */
const FULL_WIDTH = "(max-width: 760px)";

/**
 * @param {HTMLElement} mount
 * @param {{
 *   texts: (issue: number) => TextState,
 *   onChange: () => void,
 *   resize: (change: () => void) => void,
 *   giveFocus: (button: HTMLElement | null) => void,
 * }} input `resize` runs a change of the page width, `giveFocus` focuses the
 * button, or a control in view when the reader cannot see the button.
 */
export function createIssuePanel(
  mount,
  { texts, onChange, resize, giveFocus },
) {
  const doc = mount.ownerDocument;
  const page = doc.documentElement;
  const full = window.matchMedia(FULL_WIDTH);
  /** @type {Panel | null} */ let panel = null;

  /** @returns {HTMLElement | null} */
  const opener = () =>
    panel && mount.querySelector(`[data-issue-text="${panel.number}"]`);

  /** @param {IssueSummary} issue @param {boolean} onBoard @returns {Panel} */
  function build(issue, onBoard) {
    const root = el(doc, "aside", "issue-panel");
    root.setAttribute("aria-label", `Issue #${issue.number}`);
    const head = el(doc, "header", "panel-head"),
      top = el(doc, "div", "panel-top"),
      title = el(doc, "h2", "panel-title"),
      labels = el(doc, "div", "panel-labels"),
      link = externalLink(doc, "View on the host", issue.url, "panel-link"),
      close = el(doc, "button", "icon-btn panel-close", "×");
    title.tabIndex = -1;
    close.type = "button";
    close.dataset.action = "close-issue-text";
    close.setAttribute("aria-label", "Close issue panel");
    top.append(el(doc, "span", "panel-num", `#${issue.number}`), link, close);
    head.append(top, title, labels);
    if (onBoard) {
      const open = el(doc, "a", "btn btn-primary btn-sm", "Open issue page");
      open.href = `#/issue/${issue.number}`;
      head.append(open);
    }
    const body = el(doc, "div", "panel-body");
    root.append(head, body);
    return {
      root,
      number: issue.number,
      title,
      labels,
      link,
      body,
      drawn: null,
    };
  }

  /** Mark the button and the card of the open issue. */
  function carry() {
    const open = panel && String(panel.number);
    for (const node of /** @type {NodeListOf<HTMLElement>} */ (
      mount.querySelectorAll("[data-issue-text]")
    ))
      node.setAttribute(
        "aria-expanded",
        String(node.dataset.issueText === open),
      );
    for (const node of /** @type {NodeListOf<HTMLElement>} */ (
      mount.querySelectorAll("[data-issue-card]")
    ))
      node.classList.toggle("is-reading", node.dataset.issueCard === open);
  }

  /** Draw the text again, and keep what the reader sees and has the focus on. */
  function drawText() {
    if (!panel) return;
    const state = texts(panel.number);
    if (state === panel.drawn) return;
    const { body, title, link } = panel;
    if (state.text) link.textContent = `View on ${state.text.hostName}`;
    const posts = () => [...body.querySelectorAll(".post")];
    const boxes = () => [...body.querySelectorAll("pre, table")];
    const top = body.getBoundingClientRect().top;
    const reading = posts().findIndex(
      (post) => post.getBoundingClientRect().bottom > top,
    );
    const at = body.scrollTop;
    const from = posts()[reading]?.getBoundingClientRect().top ?? 0;
    const sideways = boxes().map((box) => box.scrollLeft);
    const focused = doc.activeElement;
    const inBody = body.contains(focused);
    const inPost = posts().findIndex((post) => post.contains(focused));
    const href = focused?.getAttribute("href");
    /** The links with the address of the focused one. @param {Element} [within] */
    const links = (within) =>
      [...(within?.querySelectorAll("a[href]") ?? [])].filter(
        (link) => link.getAttribute("href") === href,
      );
    const nth = focused ? links(posts()[inPost]).indexOf(focused) : -1;

    body.replaceChildren(renderIssueText(doc, state));
    panel.drawn = state;
    boxes().forEach((box, index) => {
      box.scrollLeft = sideways[index] ?? 0;
    });
    body.scrollTop = at;
    // A line above the text comes and goes: keep the post in view still.
    const post = posts()[reading];
    if (at && post) body.scrollTop += post.getBoundingClientRect().top - from;
    if (!inBody) return;
    const same = links(posts()[inPost]);
    // A deleted comment moves the post: look in the others too.
    const next = same[nth] ?? same[0] ?? links(body)[0] ?? title;
    /** @type {HTMLElement} */ (next).focus({ preventScroll: true });
  }

  /** Show new data of the issue. @param {IssueSummary} [issue] */
  function update(issue) {
    if (!panel) return;
    if (issue?.number === panel.number) {
      panel.title.textContent = issue.title;
      panel.labels.replaceChildren(
        ...issue.labels.map((label) => renderLabel(doc, label)),
      );
    }
    drawText();
  }

  /** The page behind a panel that covers it takes no input. */
  function cover() {
    const on = panel !== null && full.matches;
    const lost = on && mount.contains(doc.activeElement);
    mount.inert = on;
    if (lost) panel?.title.focus({ preventScroll: true });
  }
  full.addEventListener("change", cover);

  /** @param {IssueSummary} issue @param {boolean} onBoard */
  function open(issue, onBoard) {
    const next = build(issue, onBoard);
    const last = panel;
    panel = next;
    if (last) last.root.replaceWith(next.root);
    else
      resize(() => {
        mount.after(next.root);
        page.classList.add("has-issue-panel");
      });
    if (last) next.root.classList.add("is-change");
    // The texts load first, so that the panel draws the state of this issue.
    onChange();
    update(issue);
    carry();
    next.title.focus({ preventScroll: true });
    cover();
  }

  /** @param {boolean} [refocus] */
  function close(refocus = true) {
    if (!panel) return;
    const { root } = panel;
    const button = opener();
    const focused = doc.activeElement;
    // A reader who went back to the page, such as to the message box, stays.
    const returns =
      focused === doc.body || focused === button || root.contains(focused);
    panel = null;
    cover();
    resize(() => {
      root.remove();
      page.classList.remove("has-issue-panel");
    });
    carry();
    onChange();
    if (refocus && returns) giveFocus(button);
  }

  // Escape closes only the topmost thing. The waiting menu closes itself before
  // this module gets the event, so look at it first.
  let topmost = false;
  doc.addEventListener(
    "keydown",
    () => {
      topmost = !doc.querySelector("dialog[open], .wait-menu:not([hidden])");
    },
    true,
  );
  doc.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      topmost &&
      !event.defaultPrevented &&
      !event.isComposing
    )
      close();
  });

  return {
    issue: () => panel?.number ?? null,
    /** @param {IssueSummary} issue @param {boolean} onBoard */
    toggle(issue, onBoard) {
      if (panel?.number === issue.number) close();
      else open(issue, onBoard);
    },
    close,
    update,
    carry,
  };
}
