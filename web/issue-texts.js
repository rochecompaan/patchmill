/**
 * The texts of the issues on screen: the issue in the panel, and an issue page
 * without messages. They load when the reader opens them, and again every
 * minute while the tab is visible.
 */
/** @typedef {import('../src/web/api-types.ts').IssueTextResponse} IssueTextResponse */
/** @typedef {{ status: "loading" | "ready" | "error", text: IssueTextResponse | null }} TextState */
/** `state` changes only with what the reader sees, `latest` with every load. */
/** @typedef {{ state: TextState, latest: IssueTextResponse | null, busy: boolean, loadedAt: number, cancel: () => void }} Shown */

const REFRESH_MS = 60_000;

/** The line about a failed check shows when the text was last read. @param {TextState} state */
const isStale = ({ status, text }) => status === "error" || !!text?.stale;

/** @param {TextState} state what the reader sees of it */
const visibleContent = (state) =>
  JSON.stringify(
    isStale(state)
      ? state
      : { ...state, text: state.text && { ...state.text, readAt: null } },
  );

/**
 * @param {{
 *   load: (issue: number) => Promise<IssueTextResponse>,
 *   changed: (issue: number) => void,
 *   visible: () => boolean,
 *   clock: { now(): number, after(ms: number, fn: () => void): () => void },
 * }} input
 */
export function createIssueTexts({ load, changed, visible, clock }) {
  /** @type {Map<number, Shown>} */ const shown = new Map();

  /** @param {number} issue @param {Shown} entry @param {TextState} next */
  function set(issue, entry, next) {
    entry.latest = next.text;
    if (visibleContent(entry.state) === visibleContent(next)) return;
    entry.state = next;
    changed(issue);
  }

  /** @param {number} issue @param {Shown} entry */
  async function refresh(issue, entry) {
    if (entry.busy) return;
    entry.cancel();
    entry.busy = true;
    /** @type {TextState} */ let next;
    try {
      next = { status: "ready", text: await load(issue) };
    } catch {
      next = { status: "error", text: entry.latest };
    }
    // The reader closed it, or closed it and opened it again.
    if (shown.get(issue) !== entry) return;
    entry.busy = false;
    entry.loadedAt = clock.now();
    set(issue, entry, next);
    if (shown.get(issue) === entry) schedule(issue, entry);
  }

  /** @param {number} issue @param {Shown} entry */
  function schedule(issue, entry) {
    entry.cancel();
    if (entry.busy || !visible()) return;
    const wait = entry.loadedAt + REFRESH_MS - clock.now();
    if (wait <= 0) void refresh(issue, entry);
    else entry.cancel = clock.after(wait, () => schedule(issue, entry));
  }

  return {
    /** Load these issues, and forget the others. @param {readonly number[]} issues */
    show(issues) {
      for (const [issue, entry] of shown)
        if (!issues.includes(issue)) {
          entry.cancel();
          shown.delete(issue);
        }
      for (const issue of issues) {
        if (shown.has(issue)) continue;
        /** @type {Shown} */
        const entry = {
          state: { status: "loading", text: null },
          latest: null,
          busy: false,
          loadedAt: 0,
          cancel: () => {},
        };
        shown.set(issue, entry);
        void refresh(issue, entry);
      }
    },
    /** @param {number} issue @returns {TextState} */
    get: (issue) =>
      shown.get(issue)?.state ?? { status: "loading", text: null },
    /** @param {number} issue */
    retry(issue) {
      const entry = shown.get(issue);
      if (!entry || entry.busy) return;
      set(issue, entry, { status: "loading", text: entry.latest });
      void refresh(issue, entry);
    },
    visibilityChanged() {
      for (const [issue, entry] of shown) schedule(issue, entry);
    },
    dispose() {
      this.show([]);
    },
  };
}
