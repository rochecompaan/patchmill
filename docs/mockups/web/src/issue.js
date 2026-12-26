// The issue page: the current one, or the same page with the proposed changes.
import { el } from "web/dom.js";
import { renderIssue as currentIssue } from "web/issue.js";
import { PHASES } from "web/state.js";
import { PROPOSED, data } from "mock/mode.js";
import { issueText, label, rich } from "mock/rich.js";
import { peekButton } from "mock/peek.js";
import { modelFor, modelName, setModel } from "mock/server.js";

let visit = null; // The issue on screen; null after every navigation.
let pinned = false; // The full header stays on screen.
let picking = false; // The model menu is open.
let seen = 0; // Thread length when the reader was last at the end.
let total = 0;
window.addEventListener("hashchange", () => {
  visit = null;
  picking = false;
});

const fromEnd = () =>
  document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
function toEnd(behavior = "instant") {
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior });
}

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

  const labels = el(doc, "div", "ihead-labels");
  for (const item of issue.labels) labels.append(label(doc, item.name));
  header.querySelector(".ihead-top").after(labels);
  header
    .querySelector(".control")
    .prepend(peekButton(doc, issue.number, "Read issue"));
  header.after(compactHeader(doc, issue, header));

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

  // Open at the latest message.
  total = events.length;
  const jump = el(doc, "button", "btn btn-sm jump");
  jump.type = "button";
  jump.onclick = () =>
    toEnd(
      matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    );
  composer.prepend(jump);
  if (visit !== issue.number) {
    visit = issue.number;
    pinned = false;
    seen = total;
    if (started) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          toEnd();
          onScroll();
        }),
      );
    }
  }
  requestAnimationFrame(onScroll);
  return page;
}

/** Runs on every scroll: shows the compact header and the jump button. */
function onScroll() {
  const slot = document.querySelector(".mini-slot");
  if (!slot) return;
  const top = document.querySelector(".topbar").getBoundingClientRect().bottom;
  const shown =
    !pinned &&
    slot.getBoundingClientRect().top <= top + 1 &&
    window.scrollY > 0;
  const mini = slot.firstChild;
  mini.classList.toggle("is-shown", shown);
  mini.inert = !shown;
  const jump = document.querySelector(".jump");
  if (!jump) return;
  const away = fromEnd();
  if (away < 120) seen = total;
  const fresh = total - seen;
  jump.textContent = fresh > 0 ? `${fresh} new ↓` : "Latest ↓";
  jump.classList.toggle("has-new", fresh > 0);
  jump.hidden = away < 240 || !total;
}
window.addEventListener("scroll", onScroll, { passive: true });
window.addEventListener("resize", onScroll);

/* ---------- header ---------- */
function toggle(doc, open, text) {
  const button = el(doc, "button", "icon-btn head-toggle");
  button.type = "button";
  button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${open ? "m3 10 5-5 5 5" : "m3 6 5 5 5-5"}"/></svg>`;
  button.setAttribute("aria-label", text);
  button.setAttribute("aria-expanded", String(open));
  button.title = text;
  return button;
}
/**
 * One line that takes no room in the page. The full header scrolls away as
 * normal content, so nothing changes height and the thread never jumps.
 */
function compactHeader(doc, issue, header) {
  const slot = el(doc, "div", "mini-slot");
  const mini = el(doc, "div", "mini");
  mini.inert = true;
  const inner = el(doc, "div", "mini-inner");
  const expand = toggle(doc, false, "Show the full header");
  const collapse = toggle(doc, true, "Collapse the header");
  collapse.classList.add("head-collapse");
  const pin = (on) => {
    pinned = on;
    header.classList.toggle("is-pinned", on);
    onScroll();
    (on ? collapse : expand).focus({ preventScroll: true });
  };
  expand.onclick = () => pin(true);
  collapse.onclick = () => pin(false);
  header.classList.toggle("is-pinned", pinned);
  header.querySelector(".control").append(collapse);
  const title = el(doc, "span", "mini-title");
  title.append(el(doc, "span", "inum", `#${issue.number}`), issue.title);
  title.title = issue.title;
  const phase = PHASES.find((p) => p.id === issue.phase);
  inner.append(expand, title);
  if (phase) inner.append(el(doc, "span", "mini-phase", phase.label));
  const status = header.querySelector(".meta-item").cloneNode(true);
  status.classList.add("mini-status");
  inner.append(status);
  const action = header.querySelector(".control [data-action]");
  if (action) {
    const copy = action.cloneNode(true);
    copy.classList.add("btn-sm");
    inner.append(copy);
  }
  mini.append(inner);
  slot.append(mini);
  return slot;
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
