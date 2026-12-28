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
