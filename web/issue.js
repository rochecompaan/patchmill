import { el, icon, externalLink, person, elapsed } from "./dom.js";
import { renderLabel } from "./labels.js";
import { issueButton } from "./issue-text.js";
import { renderThread } from "./thread.js";
import { renderCompactHeader } from "./compact-header.js";
import {
  presentationFor,
  sessionPresentation,
  railSteps,
  reasonIsLong,
} from "./state.js";
import { liveElapsedSeconds } from "./live-issue.js";
import { remainingDocumentLinks } from "./links.js";
/** @typedef {import('../src/web/api-types.ts').IssueDetail} IssueDetail */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** @typedef {import('./state.js').Presentation} Presentation */

/** @param {Document} doc @param {import('./state.js').RunAction|'stop-reply'} action @param {string} text @param {string} [className] */
function button(doc, action, text, className = "btn") {
  const b = el(doc, "button", className);
  b.type = "button";
  b.dataset.action = action;
  const symbol = {
    start: "play",
    resume: "play",
    pause: "pause",
    retry: "retry",
    "stop-reply": "stop",
  }[action];
  b.append(icon(doc, "icon-" + symbol), doc.createTextNode(text));
  return b;
}

/** @param {Document} doc @param {Pick<IssueDetail,'summary'|'run'>} detail */
function renderRail(doc, detail) {
  const rail = el(doc, "ol", "rail");
  rail.setAttribute("aria-label", "Workflow");
  for (const step of railSteps(detail)) {
    const className = {
      done: "done",
      current: "current",
      stopped: "current is-blocked",
      todo: "",
    }[step.state];
    const item = el(doc, "li", className, step.label);
    if (step.state === "current" || step.state === "stopped")
      item.setAttribute("aria-current", "step");
    if (step.pr) item.append(el(doc, "span", "pr-tag", "PR"));
    if (step.state === "stopped")
      item.append(el(doc, "span", "visually-hidden", ", stopped"));
    rail.append(item);
  }
  return rail;
}

/** The recorded reason of a stopped run. Long text is clamped with a toggle. @param {Document} doc @param {string} reason */
function renderStopReason(doc, reason) {
  const long = reasonIsLong(reason);
  const block = el(doc, "div", "stop-reason" + (long ? " is-clamped" : ""));
  block.setAttribute("role", "note");
  block.setAttribute("aria-labelledby", "stop-reason-label");
  const label = el(doc, "div", "stop-reason-label", "Why it stopped");
  label.id = "stop-reason-label";
  const text = el(doc, "p", "stop-reason-text", reason);
  text.id = "stop-reason-text";
  block.append(label, text);
  if (long) {
    const toggle = el(doc, "button", "", "Show more");
    toggle.type = "button";
    toggle.dataset.action = "toggle-reason";
    toggle.dataset.key = "stop-reason";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", text.id);
    block.append(toggle);
  }
  return block;
}

/** @param {Document} doc @param {IssueDetail} detail @param {string} name @param {Presentation} p @param {boolean} live */
function renderMeta(doc, detail, name, p, live) {
  const issue = detail.summary;
  const meta = el(doc, "div", "meta"),
    status = el(doc, "span", "meta-item");
  status.append(el(doc, "i", p.dotClass), el(doc, "b", "", p.statusLabel));
  meta.append(status);
  if (issue.step)
    meta.append(el(doc, "span", "meta-item mono", "step " + issue.step));
  const seconds = liveElapsedSeconds(detail, Date.now());
  if (seconds !== null) {
    const item = el(
      doc,
      "span",
      "meta-item mono",
      "elapsed " + elapsed(seconds),
    );
    if (detail.run?.outcome === "active") item.dataset.liveElapsed = "";
    meta.append(item);
  }
  for (const pr of issue.pullRequests) {
    const item = el(doc, "span", "meta-item");
    item.append(
      externalLink(doc, pr.label, pr.url, "pr-link"),
      el(doc, "span", "pr-state", pr.state),
    );
    meta.append(item);
  }
  if (detail.run) {
    for (const [label, value] of [
      ["started", detail.run.startedAt],
      ["ended", detail.run.finishedAt],
    ]) {
      if (!value || !Number.isFinite(Date.parse(value))) continue;
      const item = el(doc, "span", "meta-item run-time", label + " ");
      const time = el(
        doc,
        "time",
        "",
        new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "UTC",
        }).format(new Date(value)) + " UTC",
      );
      time.dateTime = value;
      item.append(time);
      meta.append(item);
    }
  }
  if (
    detail.run?.outcome !== "active" &&
    (detail.run || (issue.status === "done" && detail.finalUsage))
  ) {
    const usage = detail.finalUsage;
    const amount = usage?.cost
      ? new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: usage.cost.currency,
          minimumFractionDigits: 4,
          maximumFractionDigits: 4,
        }).format(Number(usage.cost.amount))
      : null;
    const cost =
      amount && usage?.cost?.partial
        ? `${amount} (partial)`
        : (amount ?? (usage?.unpriced ? "Unpriced" : null));
    const tokens =
      usage?.tokens === null || usage?.tokens === undefined
        ? "tokens not recorded"
        : `${new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(usage.tokens)} tokens`;
    meta.append(
      el(
        doc,
        "span",
        "meta-item mono",
        usage
          ? `Cost, all retained attempts: ${cost ?? "not recorded"} · ${tokens}`
          : "Cost not recorded",
      ),
    );
  }
  const here = el(doc, "span", "meta-item"),
    presence = el(doc, "span", "presence");
  if (live) {
    // Live presence is painted in place from the event stream
    // (presence-view.js); a screen reader hears only the hidden text.
    const label = el(doc, "span", "", "here now");
    label.setAttribute("aria-hidden", "true");
    presence.dataset.live = "";
    presence.setAttribute("aria-hidden", "true");
    const own = person(doc, name, true);
    own.setAttribute("aria-hidden", "true");
    presence.append(own);
    here.append(
      label,
      presence,
      el(doc, "span", "visually-hidden presence-text", "Here now: you"),
    );
  } else {
    for (const who of new Set([name, ...detail.participants]))
      presence.append(person(doc, who, true));
    here.append("here now ", presence);
  }
  meta.append(here);
  return meta;
}

/**
 * The issue comes before its planning documents, in the same group.
 * @param {Document} doc @param {IssueDetail} detail
 */
function renderArtifactChips(doc, { summary, artifacts: entries }) {
  const artifacts = el(doc, "div", "artifacts");
  const issue = issueButton(doc, summary, "pill");
  for (const [group, kinds] of [
    ["Planning", ["design", "spec", "plan", "mockup", "diagram", "explainer"]],
    ["Code review", ["shots"]],
  ]) {
    const items = entries.filter((a) => kinds?.includes(a.kind));
    if (!items.length) continue;
    const row = el(doc, "div", "art-group");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", String(group) + " artifacts");
    row.append(el(doc, "span", "art-label", String(group)));
    if (group === "Planning") row.append(issue);
    for (const artifact of items) {
      const chip = el(
        doc,
        "button",
        "art-chip" + (artifact.draft ? " is-draft" : ""),
      );
      chip.type = "button";
      chip.dataset.artifactId = artifact.id;
      // A stable key, so focus survives the re-render of a live update.
      chip.dataset.key = `artifact:${artifact.id}`;
      chip.setAttribute("aria-haspopup", "dialog");
      const label = {
        design: "Design",
        spec: "Spec",
        plan: "Plan",
        mockup: "Mockup",
        diagram: "Diagram",
        explainer: "Explainer",
        shots: "Screenshots",
      }[artifact.kind];
      chip.append(
        icon(doc, "icon-" + artifact.kind),
        doc.createTextNode(label),
      );
      if (artifact.draft) chip.append(el(doc, "span", "art-draft", "draft"));
      row.append(chip);
    }
    artifacts.append(row);
  }
  if (!artifacts.contains(issue)) artifacts.prepend(issue);
  return artifacts;
}

/** @param {Document} doc @param {IssueDetail} detail @param {string} name @param {Presentation} p @param {boolean} [live] */
function renderHeader(doc, detail, name, p, live = false) {
  const issue = detail.summary;
  const header = el(doc, "header", "ihead"),
    inner = el(doc, "div", "ihead-inner");
  header.dataset.issue = String(issue.number);
  const back = el(doc, "a", "back", "← Board");
  back.href = "#/board";
  inner.append(back);
  const top = el(doc, "div", "ihead-top"),
    title = el(doc, "h1", "ititle");
  title.append(
    externalLink(doc, "#" + issue.number, issue.url, "inum"),
    doc.createTextNode(issue.title),
  );
  const control = el(doc, "div", "control");
  if (p.header === "terminal")
    control.append(
      el(doc, "span", "note-pill", p.terminalNote ?? "Running in a terminal"),
    );
  else if (p.header && p.control) {
    const b = button(doc, p.header, p.control.label, p.control.className);
    if (p.header === "pause") b.setAttribute("aria-label", "Pause Web session");
    control.append(b);
  }
  top.append(title, control);
  inner.append(top);
  if (issue.labels.length) {
    const labels = el(doc, "div", "ihead-labels");
    for (const label of issue.labels) labels.append(renderLabel(doc, label));
    inner.append(labels);
  }
  inner.append(renderRail(doc, detail), renderMeta(doc, detail, name, p, live));
  const reason = detail.run?.reason;
  if (typeof reason === "string" && reason.trim())
    inner.append(renderStopReason(doc, reason));
  inner.append(renderArtifactChips(doc, detail));
  const hostLinks = remainingDocumentLinks(
    issue.documentLinks,
    detail.artifacts,
  );
  if (hostLinks.length) {
    const links = el(doc, "div", "artifacts");
    links.setAttribute("aria-label", "Planning documents");
    for (const link of hostLinks)
      links.append(
        externalLink(
          doc,
          link.kind === "spec" ? "Spec" : "Plan",
          link.url,
          "art-chip document-link",
        ),
      );
    inner.append(links);
  }
  header.append(inner);
  return header;
}

/** @param {Document} doc @param {IssueSummary} issue @param {string} name @param {string} draft @param {Presentation} p @param {'sample'|'live'} source @param {boolean} sessions */
function renderComposer(doc, issue, name, draft, p, source, sessions) {
  const footer = el(doc, "footer", "composer");
  if (p.composer === "terminal" || p.composer === "finished") {
    footer.append(el(doc, "div", "note-bar", p.composerHint));
    return footer;
  }
  const disabled = p.composer === "disabled";
  const form = el(
    doc,
    "form",
    "composer-box" + (disabled ? " is-disabled" : ""),
  );
  form.id = "composer";
  const input = el(doc, "textarea");
  input.id = "composer-input";
  input.dataset.issue = String(issue.number);
  input.rows = 1;
  input.placeholder =
    source === "live" && disabled && !sessions
      ? "Live chat is not available yet."
      : "Message the agent as " + name;
  input.setAttribute("aria-label", "Message the agent");
  input.value = draft;
  input.disabled = disabled;
  form.append(input);
  if (p.stopReply)
    form.append(button(doc, "stop-reply", "Stop reply", "btn btn-stop"));
  const send = el(doc, "button", "btn btn-primary", "Send");
  send.type = "submit";
  send.disabled = disabled;
  form.append(send);
  const hint = el(doc, "p", "composer-hint");
  hint.append(el(doc, "i", p.dotClass), el(doc, "span", "", p.composerHint));
  if (source === "live") {
    // Filled in place from presence; screen readers do not hear typing.
    const typing = el(doc, "span", "typing");
    typing.setAttribute("aria-hidden", "true");
    hint.append(typing);
  }
  hint.append(
    el(doc, "span", "kbd-hint", "Enter to send · Shift+Enter for a new line"),
  );
  footer.append(form, hint);
  return footer;
}

/** @param {Document} doc @param {NonNullable<IssueDetail['session']>} session @param {IssueDetail['artifacts']} artifacts */
function renderQuestion(doc, session, artifacts) {
  const question = session.question;
  const card = el(doc, "div", "question-card");
  if (!question) return card;
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "Question from the Issue run");
  const text = el(doc, "div", "question-text");
  text.append(el(doc, "strong", "", question.title));
  if (question.message)
    text.append(doc.createTextNode("\n" + question.message));
  const choices = el(doc, "div", "question-choices");
  for (const option of question.options) {
    const b = el(doc, "button", "btn", option);
    b.type = "button";
    b.dataset.action = "answer";
    b.dataset.question = question.id;
    b.dataset.choice = option;
    choices.append(b);
  }
  card.append(text);
  // The approval question names the page. On a phone, its chip is off screen.
  const asked = /^ *Design +(.+ \(version [0-9a-f]+\))$/m.exec(
    question.title,
  )?.[1];
  const design = artifacts.find(
    (a) => a.kind === "design" && asked === `${a.path} (version ${a.version})`,
  );
  // Another computer can push a newer page, rename it, or remove it.
  if (asked && !design)
    card.append(
      el(
        doc,
        "p",
        "question-note",
        "The web app does not have this version of the design page. The page may have changed since this question was asked. Check what changed before you answer.",
      ),
    );
  else if (design) {
    const row = el(doc, "div", "question-choices"),
      open = el(doc, "button", "art-chip");
    open.type = "button";
    open.dataset.artifactId = design.id;
    open.dataset.key = `question-artifact:${design.id}`;
    open.setAttribute("aria-haspopup", "dialog");
    open.append(icon(doc, "icon-design"), doc.createTextNode("Open design"));
    row.append(open);
    card.append(row);
  }
  card.append(choices);
  return card;
}

/** @param {Document} doc @param {IssueDetail} detail */
function renderSession(doc, detail) {
  const session = /** @type {NonNullable<IssueDetail['session']>} */ (
    detail.session
  );
  const section = el(doc, "section", "web-session");
  section.setAttribute("aria-label", "Web session");
  section.append(el(doc, "h2", "web-session-heading", "Web session"));
  const entries = renderThread(doc, {
    ...detail,
    thread: session.entries,
    summary: {
      ...detail.summary,
      status: session.state === "replying" ? "working" : "idle",
    },
  });
  entries.removeAttribute("aria-label");
  section.append(...entries.childNodes);
  if (session.question)
    section.append(renderQuestion(doc, session, detail.artifacts));
  return section;
}

/** @param {Document} doc @param {IssueDetail} detail @param {string} name @param {string} draft @param {'sample'|'live'} [source] @param {import('./controller.js').PageState['connection']} [connection] @param {boolean} [sessions] */
export function renderIssue(
  doc,
  detail,
  name,
  draft,
  source = "sample",
  connection = null,
  sessions = false,
) {
  const p = presentationFor(detail.summary);
  const web = source === "live" ? sessionPresentation(detail, sessions) : null;
  if (source === "live") {
    p.statusLabel = !detail.run
      ? "No run yet"
      : {
          active: "Run active",
          completed: "Finished",
          stopped: "Stopped",
          paused: "Paused",
          incomplete: "Incomplete",
        }[detail.run.outcome];
    if (detail.run?.outcome === "active") p.dotClass = "dot dot-live";
  }
  const fragment = doc.createDocumentFragment();
  const active = source === "live" && detail.run?.outcome === "active";
  const liveSession =
    web && detail.session && detail.session.state !== "ended"
      ? detail.session
      : null;
  // A live Web session shows its own working row.
  const thread = renderThread(
    doc,
    liveSession
      ? { ...detail, summary: { ...detail.summary, status: "idle" } }
      : detail,
  );
  thread.setAttribute("aria-label", "Issue thread");
  if (source === "live") {
    thread.classList.add("is-recorded");
    if (detail.body !== null)
      thread.append(el(doc, "div", "issue-body", detail.body));
    if (!detail.run) {
      const empty = el(doc, "div", "empty");
      empty.append(
        el(doc, "h2", "", "No run yet"),
        el(doc, "p", "", "This issue has no recorded Issue run."),
      );
      thread.append(empty);
    }
  } else if (!detail.thread.length) {
    const empty = el(doc, "div", "empty");
    empty.append(
      icon(doc, "sym-wheel"),
      el(doc, "h2", "", "No run yet"),
      el(
        doc,
        "p",
        "",
        "Start planning to brainstorm this issue with an agent.",
      ),
      button(doc, "start", "Start planning", "btn btn-primary"),
    );
    thread.append(empty);
  }
  // An ended session is in the run files; only a live one renders here.
  if (liveSession) thread.append(renderSession(doc, detail));
  /** @type {Presentation} */
  const shown = web
    ? { ...p, ...web }
    : source === "live" &&
        p.composer !== "terminal" &&
        p.composer !== "finished"
      ? {
          ...p,
          composer: "disabled",
          stopReply: false,
          composerHint: "View only. Messages come with live chat.",
        }
      : p;
  const header = renderHeader(
    doc,
    detail,
    name,
    web ? shown : p,
    source === "live",
  );
  if ((active || liveSession) && connection) {
    const status = el(
      doc,
      "span",
      "meta-item connection-state",
      connection === "reconnecting"
        ? "Reconnecting…"
        : connection === "connecting"
          ? "Connecting…"
          : "Live",
    );
    if (connection === "live") status.prepend(el(doc, "i", "dot dot-live"));
    header.querySelector(".meta")?.append(status);
  }
  fragment.append(
    header,
    renderCompactHeader(doc, detail.summary, header),
    thread,
    renderComposer(doc, detail.summary, name, draft, shown, source, sessions),
  );
  return fragment;
}
