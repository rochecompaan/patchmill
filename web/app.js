import { createApi, newRequestId } from "./api.js";
import { createPageController } from "./controller.js";
import { parseRoute, createDraftStore } from "./state.js";
import { renderPage } from "./page.js";
import { STAGES } from "./board-parts.js";
import { createViewState } from "./view-state.js";
import { boardKeyDirection, createBoardPosition } from "./board-position.js";
import {
  readBoardView,
  readName,
  saveBoardView,
  saveName,
  preferredTheme,
} from "./preferences.js";
import { createCompactHeader } from "./compact-header.js";
import { createLatest, entryCount } from "./latest.js";
import { createIssuePanel } from "./issue-panel.js";
import { renderIssueText, replaceIssueText } from "./issue-text.js";
import { createIssueTexts } from "./issue-texts.js";
import { mountViewSwitch } from "./view-switch.js";
import { mountArtifactViewer } from "./artifacts.js";
import { mountSyncStatus } from "./sync-status.js";
import { liveElapsedSeconds } from "./live-issue.js";
import { elapsed } from "./dom.js";
import { createTypingSignal } from "./typing.js";
import { paintPresence, presenceChanges } from "./presence-view.js";
import { createProjectIdentity } from "./project-identity.js";
import { createNotifier } from "./notifications.js";
import { mountWaitingIndicator } from "./waiting-indicator.js";
const mount = /** @type {HTMLElement} */ (document.getElementById("app"));
const notice = /** @type {HTMLElement} */ (document.getElementById("notice"));
const nameDialog = /** @type {HTMLDialogElement} */ (
  document.getElementById("name-dialog")
);
const nameInput = /** @type {HTMLInputElement} */ (
  document.getElementById("name-input")
);
const nameError = /** @type {HTMLElement} */ (
  document.getElementById("name-error")
);
const themeSwitch = /** @type {HTMLButtonElement} */ (
  document.getElementById("theme-switch")
);
/** @type {import('./preferences.js').PreferenceStorage} */ let storage = null;
try {
  storage = localStorage;
} catch {
  /* Storage can be disabled. */
}
const viewer = mountArtifactViewer(
  /** @type {HTMLDialogElement} */ (document.getElementById("viewer")),
);
const syncStatus = mountSyncStatus(
  /** @type {HTMLElement} */ (document.getElementById("sync-status")),
  {
    now: () => Date.now(),
    every: (ms, fn) => {
      const id = window.setInterval(fn, ms);
      return () => window.clearInterval(id);
    },
  },
);
const announcement = document.createElement("p");
announcement.className = "visually-hidden";
announcement.setAttribute("role", "status");
mount.after(announcement);
// Joins and leaves get their own polite status element, so they do not
// replace a run announcement.
const presenceStatus = document.createElement("p");
presenceStatus.className = "visually-hidden";
presenceStatus.setAttribute("role", "status");
announcement.after(presenceStatus);
// The tab title and favicon name the repository once its data has loaded.
const identity = createProjectIdentity({
  setTitle: (title) => {
    document.title = title;
  },
  setIcon: (href) =>
    document.querySelector('link[rel="icon"]')?.setAttribute("href", href),
  loadMark: async () => {
    const response = await fetch("/images/mark.svg");
    if (!response.ok) throw Error(`mark.svg: ${response.status}`);
    return response.text();
  },
});
let linkedArtifact = "";
/** The one name for the stream, the own avatar and typing signals. */
let savedName = readName(storage);
let name = savedName ?? "You";
/** @type {readonly import('../src/web/api-types.ts').PresencePerson[]|null} */
let people = null;
/** @type {{issue:number,signal:ReturnType<typeof createTypingSignal>}|null} */
let typing = null;
const drafts = createDraftStore();
const viewState = createViewState(mount, drafts);
const { captureDraft } = viewState;
const boardPosition = createBoardPosition(mount);
const compactHeader = createCompactHeader(mount);
const latest = createLatest(
  mount,
  () => compactHeader.giveFocus(),
  compactHeader.edge,
);
let boardView = readBoardView(storage);
/** Stages that the reader opened in Rows. @type {Set<import('../src/web/api-types.ts').ColumnId>} */
const openedStages = new Set();
/** What the reader opened in Queue: reasons by issue, waiting lists by section. */
const openedQueue = {
  /** @type {Set<number>} */ reasons: new Set(),
  /** @type {Set<string>} */ waiting: new Set(),
};
const viewSwitch = mountViewSwitch(
  /** @type {HTMLElement} */ (document.getElementById("view-switch")),
  {
    view: boardView,
    onSelect: (view) => {
      if (view === boardView) return;
      boardView = view;
      saveBoardView(storage, view);
      render();
      controller.viewChanged();
    },
  },
);
// The pages keep their own positions. The browser would restore the scroll
// position of one page on another.
history.scrollRestoration = "manual";
/** @type {import('./controller.js').PageState|undefined} */ let current;
/** @param {string} [text] */
function showNote(text = "This comes with live chat. Nothing changed.") {
  notice.hidden = false;
  notice.textContent = text;
}
/** @param {import('./controller.js').PageState} state */
function openLinkedArtifact(state) {
  if (
    state.status !== "ready" ||
    !state.issue ||
    state.route.view !== "issue" ||
    !state.route.artifactId
  )
    return;
  const artifactId = state.route.artifactId;
  const key = `${state.route.number}:${artifactId}`;
  const artifact = state.issue.issue.artifacts.find((a) => a.id === artifactId);
  if (artifact && linkedArtifact !== key) {
    linkedArtifact = key;
    // The reader did not use the chip, and it can be far out of view.
    viewer.open(artifact, () => compactHeader.giveFocus());
  }
}
function render() {
  if (!current) return;
  const saved = viewState.capture();
  boardPosition.capture();
  latest.capture();
  const sameIssue =
    saved.issue !== null &&
    current.issue?.issue.summary.number === Number(saved.issue);
  const headingWasFocused =
    document.activeElement instanceof HTMLElement &&
    document.activeElement.tagName === "H1" &&
    mount.contains(document.activeElement);
  mount.classList.toggle(
    "live-issue",
    current.status === "ready" && current.issue?.source === "live",
  );
  // Firefox loses the Tab order when the element with the focus is removed.
  // The page holds the focus meanwhile, and the steps below give it back.
  const holdsFocus =
    document.activeElement !== mount && mount.contains(document.activeElement);
  if (holdsFocus) mount.focus({ preventScroll: true });
  showTexts();
  const textIssue = pageTextIssue();
  mount.replaceChildren(
    renderPage(
      document,
      current,
      name,
      drafts,
      { view: boardView, opened: openedStages, ...openedQueue },
      textIssue === null ? null : texts.get(textIssue),
    ),
  );
  if (holdsFocus) mount.blur();
  compactHeader.carry();
  panel.carry();
  panel.update(shownSummary(panel.issue()));
  viewSwitch.update(boardView, current.route.view === "board");
  const meta = current.board ?? current.issue;
  if (meta) syncStatus.update(meta);
  const repository = meta?.repository;
  document
    .getElementById("repository-name")
    ?.replaceChildren(document.createTextNode(repository?.name ?? ""));
  identity.show(repository?.name);
  (mount.querySelector(".composer") ?? mount).prepend(notice);
  viewState.restore(saved, { keepScroll: sameIssue });
  // This changes the height of the page: do it before the scroll.
  compactHeader.fit();
  boardPosition.restore(current.board?.issues ?? []);
  latest.restore(current);
  compactHeader.sync();
  openLinkedArtifact(current);
  paintPresence(mount, savedName ?? name, people);
  const opensFromMenu =
    pendingFocusIssue !== null &&
    current.status !== "loading" &&
    current.route.view === "issue" &&
    current.route.number === pendingFocusIssue;
  if (opensFromMenu) pendingFocusIssue = null;
  if (opensFromMenu && mount.querySelector(".ihead")) {
    // The page opens at its end, where the heading can be out of view.
    compactHeader.giveFocus();
  } else if (opensFromMenu || (sameIssue && headingWasFocused)) {
    const heading = mount.querySelector("h1, h2");
    if (heading instanceof HTMLElement) {
      if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    } else {
      mount.focus({ preventScroll: true });
    }
  }
}
const api = createApi();
const texts = createIssueTexts({
  load: api.issueText,
  changed: (issue) => {
    panel.update();
    if (issue !== pageTextIssue()) return;
    // Only the text: a new message box would lose the undo history.
    /** @type {HTMLElement | null} */
    const root = mount.querySelector(".thread .issue-text");
    if (root)
      replaceIssueText(root, renderIssueText(document, texts.get(issue)), {
        scroller: document.documentElement,
        top: compactHeader.edge(),
        giveFocus: () => compactHeader.giveFocus(),
      });
  },
  visible: () => !document.hidden,
  clock: {
    now: () => Date.now(),
    after: (ms, fn) => {
      const id = window.setTimeout(fn, ms);
      return () => window.clearTimeout(id);
    },
  },
});
const panel = createIssuePanel(mount, {
  texts: texts.get,
  onChange: showTexts,
  resize: (change) => {
    if (current?.route.view !== "issue") return change();
    latest.keep(() => {
      change();
      compactHeader.fit();
    });
    compactHeader.sync();
  },
  giveFocus: compactHeader.giveFocus,
});
/** The issue whose page shows its text: it has no messages yet. */
function pageTextIssue() {
  const detail = current?.status === "ready" ? current.issue?.issue : null;
  return detail && !entryCount(detail) ? detail.summary.number : null;
}
/** Load the texts on screen, and forget the others. */
function showTexts() {
  texts.show(
    [panel.issue(), pageTextIssue()].filter((issue) => issue !== null),
  );
}
/** The issue on the board or the page. @param {number|null} number */
function shownSummary(number) {
  const page = current?.issue?.issue.summary;
  return page?.number === number
    ? page
    : current?.board?.issues.find((issue) => issue.number === number);
}
const clientId = newRequestId();
const notifier = createNotifier();
/** @type {number|null} */ let pendingFocusIssue = null;
const waitingRoot = document.getElementById("waiting-root");
const waitingIndicator = waitingRoot
  ? mountWaitingIndicator(waitingRoot, {
      permission: () => notifier.permission(),
      onRequestPermission: async () => {
        await notifier.requestPermission();
        waitingIndicator?.refreshPermission();
      },
      onSelect: (issue) => {
        if (location.hash !== `#/issue/${issue}`) pendingFocusIssue = issue;
      },
    })
  : null;
waitingIndicator?.update([]);
/** @type {{issue:number,connectionId:string}|null} */ let activeStream = null;
let attendanceSeq = 0;
/** @type {string|null} */ let lastWaitsKey = null;
/** @type {string|null} */ let latestSseWaitsKey = null;
/** @type {string|null} */ let reconciledSseKey = null;
function isAttendingNow() {
  return !document.hidden && document.hasFocus();
}
/** @param {boolean} attending @param {boolean} [keepalive] */
function sendAttendance(attending, keepalive = false) {
  if (!activeStream) return;
  attendanceSeq += 1;
  void api.attending(
    activeStream.issue,
    clientId,
    activeStream.connectionId,
    attending,
    attendanceSeq,
    keepalive,
  );
}
/**
 * Send one Web session input as the saved name. Without a saved name, the
 * name dialog opens first.
 * @param {import('./api.js').SessionAction} action @param {Record<string,string>} [body]
 * @returns {Promise<boolean>}
 */
async function sessionInput(action, body = {}) {
  const issue = current?.issue;
  if (!issue?.sessions) {
    showNote();
    return false;
  }
  if (!savedName) {
    openName();
    return false;
  }
  // One input per issue at a time: a double click or a second Enter is not
  // a second input.
  const number = issue.issue.summary.number;
  if (pendingInputs.has(number)) return false;
  pendingInputs.add(number);
  notice.hidden = true;
  try {
    const result = await api.session(number, action, {
      ...body,
      author: savedName,
    });
    if (!result.ok) showNote(result.message);
    return result.ok;
  } finally {
    pendingInputs.delete(number);
  }
}
/** @type {Set<number>} */ const pendingInputs = new Set();
/** @param {number} issue */
function newTypingSignal(issue) {
  typing?.signal.dispose();
  typing = {
    issue,
    signal: createTypingSignal({
      send: (t) =>
        savedName ? api.typing(issue, savedName, t) : Promise.resolve(false),
      clock: { now: () => Date.now() },
    }),
  };
}
/** Keep one typing signal for the live issue on screen. @param {import('./controller.js').PageState} state */
function syncTypingSignal(state) {
  const issue = state.issue;
  const number =
    state.route.view === "issue" && issue?.source === "live" && issue.sessions
      ? issue.issue.summary.number
      : null;
  if (typing && typing.issue !== number) {
    typing.signal.dispose();
    typing = null;
  }
  if (number !== null && !typing) newTypingSignal(number);
}
/** @param {readonly import('../src/web/api-types.ts').IssueSummary[]} issues */
function boardWaitingKey(issues) {
  return JSON.stringify(
    issues
      .filter((issue) => issue.status === "waiting")
      .map((issue) => [issue.number, issue.waitingReason ?? null])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  );
}
/** @param {readonly import('../src/web/api-types.ts').WaitingIssue[]} issues */
function sseWaitingKey(issues) {
  return JSON.stringify(
    issues
      .map((item) => [item.issue, item.wait.reason])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  );
}
const controller = createPageController({
  api,
  events: (url) => new EventSource(url),
  name: () => savedName,
  clientId: () => clientId,
  onStreamOpen: (issue, connectionId) => {
    activeStream = { issue, connectionId };
    sendAttendance(isAttendingNow());
  },
  onWaits: (issues) => {
    waitingIndicator?.update(issues);
    const nextKey = JSON.stringify(issues);
    const nextSseKey = sseWaitingKey(issues);
    latestSseWaitsKey = nextSseKey;
    const onBoard = current?.route.view === "board";
    const firstMismatch =
      lastWaitsKey === null &&
      onBoard &&
      Boolean(current?.board) &&
      boardWaitingKey(current?.board?.issues ?? []) !== nextSseKey;
    if (
      onBoard &&
      (firstMismatch || (lastWaitsKey !== null && nextKey !== lastWaitsKey))
    ) {
      reconciledSseKey = nextSseKey;
      controller.reload();
    }
    lastWaitsKey = nextKey;
  },
  onNotify: (event) => {
    notifier.notify(event);
  },
  onPresence: (next) => {
    const lines = presenceChanges(people, next ?? [], savedName ?? name);
    if (next && lines.length) presenceStatus.textContent = lines.join(" ");
    people = next;
    paintPresence(mount, savedName ?? name, people);
  },
  onState: (state) => {
    syncTypingSignal(state);
    if (
      state.connection === null ||
      state.route.view !== "issue" ||
      (activeStream && state.issue?.issue.summary.number !== activeStream.issue)
    )
      activeStream = null;
    const previousBoard = current?.board;
    const wasActive = current?.issue?.issue.run?.outcome === "active";
    current = state;
    if (
      state.route.view === "board" &&
      state.status === "ready" &&
      state.board &&
      latestSseWaitsKey !== null &&
      reconciledSseKey !== latestSseWaitsKey &&
      boardWaitingKey(state.board.issues) !== latestSseWaitsKey
    ) {
      reconciledSseKey = latestSseWaitsKey;
      controller.reload();
    }
    if (
      wasActive &&
      state.issue?.issue.run &&
      state.issue.issue.run.outcome !== "active"
    ) {
      announcement.textContent =
        state.issue.issue.run.outcome === "completed"
          ? "Run finished"
          : "Run stopped";
    }
    if (
      previousBoard &&
      state.board &&
      JSON.stringify({ ...previousBoard, syncedAt: null }) ===
        JSON.stringify({ ...state.board, syncedAt: null })
    ) {
      syncStatus.update(state.board);
      return;
    }
    render();
  },
  visible: () => !document.hidden,
  view: () => boardView,
  clock: {
    after: (ms, fn) => {
      const id = window.setTimeout(fn, ms);
      return () => window.clearTimeout(id);
    },
  },
});
const elapsedTimer = window.setInterval(() => {
  const detail = current?.issue?.issue;
  const node = mount.querySelector("[data-live-elapsed]");
  if (detail && node) {
    const seconds = liveElapsedSeconds(detail, Date.now());
    if (seconds !== null) node.textContent = "elapsed " + elapsed(seconds);
  }
}, 1000);
function route() {
  viewer.close();
  linkedArtifact = "";
  captureDraft();
  notice.hidden = true;
  const next = parseRoute(location.hash);
  const shown = current?.route;
  // Another document on the same issue is not a new visit.
  if (
    next.view !== "issue" ||
    shown?.view !== "issue" ||
    next.number !== shown.number
  ) {
    panel.close(false);
    compactHeader.reset();
  }
  void controller.navigate(next);
}
window.addEventListener("hashchange", route);
document.addEventListener("visibilitychange", () => {
  controller.visibilityChanged();
  texts.visibilityChanged();
  if (activeStream) sendAttendance(isAttendingNow());
});
window.addEventListener("focus", () => {
  if (activeStream) sendAttendance(isAttendingNow());
});
window.addEventListener("blur", () => {
  if (activeStream) sendAttendance(false);
});
window.addEventListener("pagehide", () => {
  if (activeStream) sendAttendance(false, true);
  controller.dispose();
  texts.dispose();
  waitingIndicator?.dispose();
  typing?.signal.dispose();
  window.clearInterval(elapsedTimer);
  syncStatus.dispose();
});
function updateName() {
  document
    .getElementById("me-name")
    ?.replaceChildren(document.createTextNode(name));
  document
    .getElementById("me-initials")
    ?.replaceChildren(document.createTextNode(name.slice(0, 2)));
  // On a phone only the initials show.
  document
    .querySelector(".name-chip")
    ?.setAttribute("aria-label", `${name}, change the name others see`);
}
function clearNameError() {
  nameError.hidden = true;
  nameError.textContent = "";
  nameInput.removeAttribute("aria-invalid");
}
nameInput.addEventListener("input", clearNameError);
function openName() {
  clearNameError();
  nameDialog.returnValue = "";
  nameInput.value = name === "You" ? "" : name;
  nameDialog.showModal();
  nameInput.focus();
}
document.getElementById("name-form")?.addEventListener("submit", (event) => {
  let renamed;
  try {
    name = saveName(storage, nameInput.value);
    renamed = name !== savedName;
    savedName = name;
  } catch (error) {
    event.preventDefault();
    nameError.textContent =
      error instanceof Error ? error.message : "Enter a valid name.";
    nameError.hidden = false;
    nameInput.setAttribute("aria-invalid", "true");
    nameInput.focus();
    return;
  }
  clearNameError();
  updateName();
  // The stream lists the new name; typing starts again under it.
  if (renamed && typing) newTypingSignal(typing.issue);
  controller.rename();
  render();
});
const osTheme = matchMedia("(prefers-color-scheme: light)");
let chosen = false;
function syncTheme() {
  const light = document.documentElement.dataset.theme === "light";
  themeSwitch.setAttribute("aria-checked", String(light));
  themeSwitch.title = light ? "Switch to dark theme" : "Switch to light theme";
}
/** @param {'light'|'dark'} theme @param {boolean} [animate] */
function applyTheme(theme, animate = false) {
  const swap = () => {
    document.documentElement.dataset.theme = theme;
    syncTheme();
  };
  if (
    animate &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches &&
    document.startViewTransition
  ) {
    document.startViewTransition(swap);
  } else swap();
}
osTheme.addEventListener("change", () => {
  if (!chosen) applyTheme(preferredTheme(storage, osTheme.matches));
});
syncTheme();
document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const artifactTrigger = target.closest("button[data-artifact-id]");
  if (artifactTrigger instanceof HTMLButtonElement) {
    const artifact = current?.issue?.issue.artifacts.find(
      (a) => a.id === artifactTrigger.dataset.artifactId,
    );
    if (artifact) viewer.open(artifact, artifactTrigger);
    return;
  }
  const action = target.closest("[data-action]")?.getAttribute("data-action");
  if (action === "skip") {
    event.preventDefault();
    mount.focus({ preventScroll: true });
    mount.scrollIntoView({ block: "start" });
  } else if (action === "name") openName();
  else if (action === "cancel-name") nameDialog.close("cancel");
  else if (action === "theme") {
    chosen = true;
    const next =
      document.documentElement.dataset.theme === "light" ? "dark" : "light";
    try {
      storage?.setItem("patchmill-theme", next);
    } catch {
      /* Keep the choice for this page. */
    }
    applyTheme(next, true);
  } else if (action === "board-left") boardPosition.move(-1);
  else if (action === "board-right") boardPosition.move(1);
  else if (action === "issue-text") {
    const issue = shownSummary(
      Number(
        target.closest("[data-issue-text]")?.getAttribute("data-issue-text"),
      ),
    );
    if (issue) panel.toggle(issue, current?.route.view === "board");
  } else if (action === "close-issue-text") panel.close();
  else if (action === "retry-issue-text") {
    const issue = mount.contains(target) ? pageTextIssue() : panel.issue();
    if (issue !== null) texts.retry(issue);
  } else if (action === "latest") latest.jump();
  else if (action === "pin-header") compactHeader.pin(true);
  else if (action === "unpin-header") compactHeader.pin(false);
  else if (action === "toggle-stage") {
    const stage = STAGES.find(
      ([id]) =>
        id === target.closest("[data-stage]")?.getAttribute("data-stage"),
    )?.[0];
    if (stage) {
      if (!openedStages.delete(stage)) openedStages.add(stage);
      render();
    }
  } else if (action === "toggle-place") {
    const issue = Number(
      target.closest("[data-place]")?.getAttribute("data-place"),
    );
    if (!openedQueue.reasons.delete(issue)) openedQueue.reasons.add(issue);
    render();
  } else if (action === "toggle-waiting") {
    const id =
      target.closest("[data-waiting]")?.getAttribute("data-waiting") ?? "";
    if (!openedQueue.waiting.delete(id)) openedQueue.waiting.add(id);
    render();
  } else if (action === "reload") void controller.retry();
  else if (action === "toggle-reason") {
    // Expand or collapse a clamped stop reason in place, without a render.
    const toggle = target.closest("[data-action]");
    const block = toggle?.closest(".stop-reason");
    if (toggle && block) {
      const expanded = block.classList.toggle("is-expanded");
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.textContent = expanded ? "Show less" : "Show more";
      // Keep the toggle in view above the sticky composer, or in a pinned
      // header, which scrolls inside itself.
      const pinned = toggle.closest(".is-pinned");
      const limit = pinned
        ? pinned.getBoundingClientRect().bottom
        : (document.querySelector(".composer")?.getBoundingClientRect().top ??
          window.innerHeight);
      const over = toggle.getBoundingClientRect().bottom + 8 - limit;
      if (over > 0)
        (pinned ?? window).scrollBy({ top: over, behavior: "instant" });
    }
  } else if (action === "earlier")
    showNote("These are sample steps. No earlier history is loaded.");
  else if (action === "start" || action === "resume" || action === "retry")
    void sessionInput("start");
  else if (action === "pause" || action === "stop-reply")
    void sessionInput(action);
  else if (action === "answer") {
    const choice = target.closest("[data-action]");
    if (choice instanceof HTMLElement)
      void sessionInput("answers", {
        questionId: choice.dataset.question ?? "",
        choice: choice.dataset.choice ?? "",
      });
  }
});
document.addEventListener("submit", (event) => {
  if (
    event.target instanceof HTMLFormElement &&
    event.target.id === "composer"
  ) {
    event.preventDefault();
    const input = event.target.querySelector("textarea");
    if (input?.value.trim()) {
      captureDraft();
      const number = current?.issue?.issue.summary.number;
      const text = input.value;
      void sessionInput("messages", { text }).then((ok) => {
        if (!ok || number === undefined) return;
        if (typing?.issue === number) typing.signal.sent();
        // A render can replace the textarea before the post returns: clear
        // the current one, and only when it still holds the sent text.
        if (drafts.get(number) === text) drafts.set(number, "");
        const box = mount.querySelector("#composer-input");
        if (
          box instanceof HTMLTextAreaElement &&
          box.dataset.issue === String(number) &&
          box.value === text
        ) {
          box.value = "";
          box.rows = 1;
        }
      });
    }
  }
});
document.addEventListener("input", (event) => {
  if (event.target instanceof HTMLTextAreaElement) {
    captureDraft();
    if (event.target.id === "composer-input" && savedName)
      typing?.signal.input(event.target.value.trim() !== "");
    event.target.rows = Math.min(
      7,
      Math.max(1, event.target.value.split("\n").length),
    );
  }
});
document.addEventListener("keydown", (event) => {
  const direction = boardKeyDirection(event);
  if (direction && mount.querySelector(".board")) {
    event.preventDefault();
    boardPosition.move(direction);
    return;
  }
  if (
    event.target instanceof HTMLTextAreaElement &&
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing
  ) {
    event.preventDefault();
    event.target.form?.requestSubmit();
  }
});
document
  .getElementById("server-authority")
  ?.replaceChildren(document.createTextNode(location.host));
updateName();
route();
if (!readName(storage)) openName();
