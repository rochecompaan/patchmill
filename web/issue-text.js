import { el, icon, person, renderBlocks } from "./dom.js";
/** @typedef {import('../src/web/api-types.ts').IssuePost} IssuePost */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** @typedef {import('./issue-texts.js').TextState} TextState */

/** @param {number} count */
const comments = (count) => (count === 1 ? "1 comment" : `${count} comments`);

/** @param {Document} doc @param {string} value */
function time(doc, value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return el(doc, "span");
  const node = el(
    doc,
    "time",
    "",
    new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(date) + " UTC",
  );
  node.dateTime = value;
  return node;
}

/** @param {Document} doc @param {IssuePost} post @param {string} verb @param {string} [none] */
function renderPost(doc, post, verb, none = "") {
  const node = el(doc, "article", "post");
  // The same post has the same key in the next text.
  node.dataset.post = post.url ?? `${post.author} ${post.at}`;
  const head = el(doc, "header", "post-head");
  const author = post.author ?? "unknown";
  const avatar = person(doc, author, true);
  avatar.setAttribute("aria-hidden", "true");
  const when = el(doc, "span", "", verb + " ");
  when.append(time(doc, post.at));
  head.append(avatar, el(doc, "b", "", author), when);
  const body = el(doc, "div", "prose");
  if (post.blocks.length) body.append(renderBlocks(doc, post.blocks));
  else if (none) body.append(el(doc, "p", "post-none", none));
  node.append(head, body);
  return node;
}

/**
 * The description of an issue and its comments, oldest first.
 * @param {Document} doc @param {TextState} state
 */
export function renderIssueText(doc, { status, text }) {
  const root = el(doc, "div", "issue-text");
  if (!text) {
    const note = el(
      doc,
      "p",
      "issue-text-note",
      status === "error" ? "Could not read the issue." : "Loading the issue…",
    );
    note.setAttribute("role", "status");
    root.append(note);
    if (status === "error") {
      const retry = el(doc, "button", "btn btn-sm", "Try again");
      retry.type = "button";
      retry.dataset.action = "retry-issue-text";
      retry.dataset.key = "retry-issue-text";
      root.append(retry);
    }
    return root;
  }
  if (text.stale || status === "error") {
    const note = el(
      doc,
      "p",
      "issue-text-note is-stale",
      "Could not check for changes.",
    );
    if (text.readAt) note.append(" Last read ", time(doc, text.readAt), ".");
    root.append(note);
  }
  root.append(renderPost(doc, text.description, "opened", "No description"));
  root.append(
    el(
      doc,
      "h3",
      "post-count",
      text.comments.length ? comments(text.comments.length) : "No comments yet",
    ),
  );
  for (const comment of text.comments)
    root.append(renderPost(doc, comment, "commented"));
  return root;
}

/** @param {Element | undefined} post */
const controls = (post) => [
  ...(post?.querySelectorAll("a[href], pre, table") ?? []),
];
/** What a link or a scroll box is, apart from its place. @param {Element} node */
const identity = (node) =>
  `${node.tagName} ${node.getAttribute("href") ?? node.textContent}`;

/**
 * Replace the text with a new one, and keep what the reader sees and has the focus on.
 * Posts can come and go, so look for the same ones and not at their places.
 * @param {HTMLElement} root the text on screen
 * @param {HTMLElement} next from renderIssueText
 * @param {{ scroller: Element, top: number, giveFocus: () => void }} view
 * `top` is where the text comes into view. `giveFocus` moves the focus when the
 * control that had it is gone.
 */
export function replaceIssueText(root, next, { scroller, top, giveFocus }) {
  const doc = root.ownerDocument;
  /** @param {Element} within */
  const posts = (within) =>
    /** @type {HTMLElement[]} */ ([...within.querySelectorAll(".post")]);
  /** @param {string | undefined} key */
  const same = (key) => posts(next).find((post) => post.dataset.post === key);
  /** The control in the new text that is the same as this one. @param {Element} node */
  const counterpart = (node) => {
    const post = posts(root).find((post) => post.contains(node));
    if (!post) return undefined;
    /** @param {Element | undefined} within */
    const alike = (within) =>
      controls(within).filter((other) => identity(other) === identity(node));
    const found = alike(same(post.dataset.post));
    return found[alike(post).indexOf(node)] ?? found[0];
  };

  const at = scroller.scrollTop;
  const inView = posts(root)
    .map((post) => ({ post, box: post.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom > top)
    .map(({ post, box }) => ({ now: same(post.dataset.post), from: box.top }))
    .find(({ now }) => now);
  const sideways = [...root.querySelectorAll("pre, table")]
    .filter((box) => box.scrollLeft)
    .map((box) => ({ now: counterpart(box), left: box.scrollLeft }));
  const focused = root.contains(doc.activeElement) ? doc.activeElement : null;
  const focus = focused && counterpart(focused);

  root.replaceWith(next);
  for (const { now, left } of sideways) if (now) now.scrollLeft = left;
  scroller.scrollTop = at;
  if (at && inView?.now)
    scroller.scrollTop += inView.now.getBoundingClientRect().top - inView.from;
  if (focus) /** @type {HTMLElement} */ (focus).focus({ preventScroll: true });
  else if (focused) giveFocus();
}

/**
 * The button that opens the panel: a "pill" before Spec and Plan on the issue
 * page, a "link" before them on a card, or an "icon" at the end of a line.
 * @param {Document} doc @param {IssueSummary} issue
 * @param {"pill" | "link" | "icon"} kind
 */
export function issueButton(doc, { number, commentCount }, kind) {
  const button = el(
    doc,
    "button",
    { pill: "art-chip", link: "issue-link", icon: "icon-btn issue-icon" }[kind],
  );
  button.type = "button";
  button.dataset.action = "issue-text";
  button.dataset.issueText = String(number);
  // A stable key, so the focus survives a live update.
  button.dataset.key = `issue-text:${number}`;
  button.setAttribute("aria-expanded", "false");
  button.setAttribute(
    "aria-label",
    `Issue #${number}` +
      (commentCount === null ? "" : `, ${comments(commentCount)}`),
  );
  if (kind !== "link") button.append(icon(doc, "icon-issue"));
  if (kind !== "icon") button.append(el(doc, "span", "issue-word", "Issue"));
  if (commentCount) button.append(el(doc, "span", "issue-count", commentCount));
  return button;
}
