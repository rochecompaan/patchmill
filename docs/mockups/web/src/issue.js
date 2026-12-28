// The issue page: the current one, or the same page with the proposed changes.
import { el } from "web/dom.js";
import { renderIssue as currentIssue } from "web/issue.js";
import { PROPOSED, data } from "mock/mode.js";
import { issueText, rich } from "mock/rich.js";
import { peekButton } from "mock/peek.js";
import { modelFor, modelName, setModel } from "mock/server.js";

let picking = false; // The model menu is open.
window.addEventListener("hashchange", () => {
  picking = false;
});

export function renderIssue(
  doc,
  detail,
  name,
  draft,
  source,
  connection,
  sessions,
) {
  const page = currentIssue(
    doc,
    detail,
    name,
    draft,
    source,
    connection,
    sessions,
  );
  if (!PROPOSED) return page;
  const issue = detail.summary;
  const events = [...detail.thread, ...(detail.session?.entries ?? [])];
  const header = page.querySelector(".ihead");
  const thread = page.querySelector(".thread");
  const composer = page.querySelector(".composer");

  // The issue comes before its spec and plan, in the same group.
  const pill = peekButton(doc, issue.number, "pill");
  const label = header.querySelector(
    '[aria-label="Planning artifacts"] .art-label',
  );
  if (label) label.after(pill);
  else header.querySelector(".artifacts").prepend(pill);

  // Issue text: open before the first run, folded above a thread.
  thread.querySelector(".issue-body")?.remove();
  const started = events.length > 0;
  if (started) {
    const fold = el(doc, "details", "issue-fold");
    fold.dataset.key = "issue-text";
    const count = data.extra[issue.number].comments.length;
    fold.append(
      el(
        doc,
        "summary",
        "",
        `Issue text${count ? ` and ${count} ${count === 1 ? "comment" : "comments"}` : ""}`,
      ),
      issueText(doc, issue.number),
    );
    thread.prepend(fold);
  } else {
    thread.querySelector(".empty")?.remove();
    thread.prepend(issueText(doc, issue.number));
  }
  for (const event of events)
    if (event.blocks?.some((b) => b.kind === "image"))
      thread
        .querySelector(`[data-event-id="${event.id}"] .prose`)
        ?.replaceChildren(rich(doc, event.blocks));

  modelControl(doc, issue, composer, name);
  return page;
}

/* ---------- model and thinking ---------- */
function modelControl(doc, issue, composer, name) {
  const now = modelFor(issue.number);
  const note = composer.querySelector(".note-bar");
  if (note) {
    note.append(el(doc, "span", "model-note", modelName(now)));
    return;
  }
  const wrap = el(doc, "div", "model");
  const button = el(doc, "button", "model-btn", modelName(now));
  button.type = "button";
  button.dataset.key = "model";
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute(
    "aria-label",
    `Model and thinking level: ${modelName(now)}`,
  );
  const menu = el(doc, "div", "model-menu");
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", "Model and thinking level");
  const show = (open) => {
    picking = open;
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.onclick = () => show(menu.hidden);
  menu.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    show(false);
    button.focus();
  };
  const running =
    issue.status !== "none" &&
    issue.status !== "paused" &&
    issue.status !== "blocked";
  const set = (next, key) => {
    setModel(issue.number, next, name);
    // Redraw this control; a live session also redraws the page.
    const box = document.querySelector(".composer");
    box.querySelector(".model")?.remove();
    modelControl(doc, issue, box, name);
    box.querySelector(`[data-pick="${key}"]`)?.focus();
  };
  const models = el(doc, "fieldset", "model-list");
  models.append(el(doc, "legend", "", "Model"));
  for (const m of data.models) {
    const row = el(doc, "button", "model-row");
    row.type = "button";
    row.dataset.pick = m.id;
    row.setAttribute("aria-pressed", String(m.id === now.id));
    row.append(el(doc, "span", "", m.name), el(doc, "small", "", m.provider));
    row.onclick = () =>
      set(
        {
          id: m.id,
          thinking: m.levels.includes(now.thinking)
            ? now.thinking
            : m.levels.at(-1),
        },
        m.id,
      );
    models.append(row);
  }
  const levels = el(doc, "fieldset", "level-list");
  levels.append(el(doc, "legend", "", "Thinking"));
  const seg = el(doc, "div", "seg");
  for (const level of data.models.find((m) => m.id === now.id).levels) {
    const b = el(doc, "button", "", level);
    b.type = "button";
    b.dataset.pick = level;
    b.setAttribute("aria-pressed", String(level === now.thinking));
    b.onclick = () => set({ ...now, thinking: level }, level);
    seg.append(b);
  }
  levels.append(seg);
  menu.append(
    models,
    levels,
    el(
      doc,
      "p",
      "model-hint",
      running
        ? "Used from the agent's next step. This issue only."
        : "Used when the session starts. This issue only.",
    ),
  );
  wrap.append(button, menu);
  show(picking);
  const hint = composer.querySelector(".composer-hint");
  hint.querySelector(".kbd-hint")?.remove();
  hint.append(wrap);
}
document.addEventListener("click", (event) => {
  if (!picking || event.target.closest?.(".model") || !event.target.isConnected)
    return;
  picking = false;
  const menu = document.querySelector(".model-menu");
  if (menu) menu.hidden = true;
  document.querySelector(".model-btn")?.setAttribute("aria-expanded", "false");
});
