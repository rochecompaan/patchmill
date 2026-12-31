import { ApiRequestError } from "./api.js";
import { applyIssueUpdate } from "./live-issue.js";
/** @typedef {{readyState:number,close:()=>void,addEventListener:(name:string,fn:(event:{data?:string})=>void)=>void}} EventSourceLike */
/** @typedef {import('./api.js').ApiClient} ApiClient */
/** @typedef {import('./state.js').Route} Route */
/** @typedef {{route:Route,status:'loading'|'ready'|'unauthorized'|'not-found'|'error',board:(import('./api.js').BoardResponse & {queue?:import('../src/web/api-types.ts').BoardQueue | undefined})|null,issue:import('./api.js').IssueResponse|null,message:string|null,connection?:'connecting'|'live'|'reconnecting'|null}} PageState */
/** @typedef {import('../src/web/api-types.ts').PresencePerson} PresencePerson */
/** @typedef {import('../src/web/api-types.ts').WaitingIssue} WaitingIssue */
/** @typedef {import('./notifications.js').NotifyPayload} NotifyPayload */
/** @param {{api:ApiClient,onState:(state:PageState)=>void,visible:()=>boolean,view?:()=>import('./preferences.js').BoardView,clock:{after:(ms:number,fn:()=>void)=>(()=>void)},events?:(url:string)=>EventSourceLike,name?:()=>string|null,clientId?:()=>string|null,onPresence?:(people:readonly PresencePerson[]|null)=>void,onStreamOpen?:(issue:number,connectionId:string)=>void,onWaits?:(issues:readonly WaitingIssue[])=>void,onNotify?:(event:NotifyPayload)=>void}} options */
export function createPageController({
  api,
  onState,
  visible,
  view,
  clock,
  events,
  name,
  clientId,
  onPresence,
  onStreamOpen,
  onWaits,
  onNotify,
}) {
  /** @type {PageState} */ let state = {
    route: { view: "board" },
    status: "loading",
    board: null,
    issue: null,
    message: null,
  };
  let generation = 0,
    disposed = false,
    busy = false,
    pendingReload = false,
    issueStreamFailed = false,
    /** The last board request was for the queue. */
    askedQueue = false;
  /** @type {AbortController|undefined} */ let active;
  /** @type {(()=>void)|undefined} */ let cancel;
  /** @type {(()=>void)|undefined} */ let cancelBoardRetry;
  let boardRetryDelay = 3000;
  let published = "";
  /** @type {EventSourceLike|undefined} */ let stream;
  /** @type {'issue'|'board'|null} */ let streamKind = null;
  /** The name that the open issue stream is listed under. */
  /** @type {string|null} */ let streamName = null;

  function stopBoardRetry() {
    cancelBoardRetry?.();
    cancelBoardRetry = undefined;
  }

  function closeStream() {
    stopBoardRetry();
    const previous = stream;
    const previousKind = streamKind;
    stream = undefined;
    streamKind = null;
    previous?.close();
    if (previousKind === "issue") {
      state = { ...state, connection: null };
      // Presence lives only as long as its issue stream.
      if (previous) onPresence?.(null);
    }
  }

  /**
   * Wire shared `waits` and `notify` listeners onto either stream kind.
   * @param {EventSourceLike} socket
   * @param {()=>boolean} isCurrent
   */
  function attachWaitListeners(socket, isCurrent) {
    socket.addEventListener("waits", (event) => {
      if (!isCurrent()) return;
      try {
        const update = JSON.parse(event.data ?? "");
        if (Array.isArray(update?.issues)) onWaits?.(update.issues);
      } catch {
        /* A bad waits frame changes nothing. */
      }
    });
    socket.addEventListener("notify", (event) => {
      if (!isCurrent()) return;
      try {
        const update = JSON.parse(event.data ?? "");
        if (
          update?.kind === "notify" &&
          typeof update.issue === "number" &&
          update.wait
        )
          onNotify?.(update);
      } catch {
        /* A bad notify frame changes nothing. */
      }
    });
  }

  function connectBoardStream() {
    if (!events || disposed || state.status === "unauthorized") return;
    if (stream && streamKind === "board") return;
    closeStream();
    const socket = events("/api/events");
    stream = socket;
    streamKind = "board";
    const current = () => !disposed && stream === socket;
    socket.addEventListener("open", () => {
      if (current()) boardRetryDelay = 3000;
    });
    attachWaitListeners(socket, current);
    socket.addEventListener("error", () => {
      if (!current()) return;
      if (socket.readyState === 2) {
        closeStream();
        const delay = boardRetryDelay;
        boardRetryDelay = Math.min(boardRetryDelay * 2, 30000);
        cancelBoardRetry = clock.after(delay, () => {
          cancelBoardRetry = undefined;
          if (!disposed && !stream && state.status !== "unauthorized")
            connectBoardStream();
        });
      }
    });
  }

  function connectIssueStream() {
    if (!events || disposed || state.issue?.source !== "live") return;
    if (stream && streamKind === "issue") return;
    closeStream();
    const issueNumber = state.issue.issue.summary.number;
    const who = name?.() ?? null;
    const client = clientId?.() ?? null;
    streamName = who;
    /** @type {string[]} */ const query = [];
    if (who) query.push("name=" + encodeURIComponent(who));
    if (client) query.push("client=" + encodeURIComponent(client));
    const socket = events(
      `/api/issues/${issueNumber}/events` +
        (query.length ? "?" + query.join("&") : ""),
    );
    stream = socket;
    streamKind = "issue";
    state = { ...state, connection: "connecting" };
    const current = () => !disposed && stream === socket;
    socket.addEventListener("open", () => {
      if (current()) {
        state = { ...state, connection: "live" };
        publish();
      }
    });
    socket.addEventListener("stream", (event) => {
      if (!current()) return;
      try {
        const update = JSON.parse(event.data ?? "");
        if (
          typeof update?.connectionId === "string" &&
          update.connectionId.length > 0
        )
          onStreamOpen?.(issueNumber, update.connectionId);
      } catch {
        /* A bad stream frame changes nothing. */
      }
    });
    socket.addEventListener("error", () => {
      if (!current()) return;
      if (socket.readyState === 2) {
        issueStreamFailed = true;
        closeStream();
        connectBoardStream();
        void load();
      } else {
        state = { ...state, connection: "reconnecting" };
        publish();
      }
    });
    // Presence is not page state: it never renders the page again.
    socket.addEventListener("presence", (event) => {
      if (!current()) return;
      try {
        const update =
          /** @type {import('../src/web/api-types.ts').PresenceUpdate} */ (
            JSON.parse(event.data ?? "")
          );
        if (Array.isArray(update.people)) onPresence?.(update.people);
      } catch {
        /* A bad presence frame changes nothing. */
      }
    });
    attachWaitListeners(socket, current);
    for (const kind of [
      "reset",
      "header",
      "thread",
      "unavailable",
      "session",
      "session-entries",
    ])
      socket.addEventListener(kind, (event) => {
        if (!current() || !state.issue) return;
        try {
          const update =
            /** @type {import('../src/web/api-types.ts').IssueUpdate} */ (
              JSON.parse(event.data ?? "")
            );
          if (update.kind === "unavailable") {
            closeStream();
            connectBoardStream();
            publish();
            return;
          }
          const wasActive = state.issue.issue.run?.outcome === "active";
          state = { ...state, issue: applyIssueUpdate(state.issue, update) };
          // A finished run without a Web session reloads for final data;
          // a Web session keeps the stream.
          if (
            wasActive &&
            update.kind !== "session" &&
            update.kind !== "session-entries" &&
            state.issue?.issue.run?.outcome !== "active" &&
            !state.issue?.issue.session
          ) {
            connectBoardStream();
            publish();
            void load({ preserveOnNotFound: true });
          } else publish();
        } catch {
          closeStream();
          connectBoardStream();
          void load();
        }
      });
  }

  function connect() {
    if (
      state.status === "ready" &&
      state.route.view === "issue" &&
      state.issue?.source === "live" &&
      !issueStreamFailed
    ) {
      connectIssueStream();
    } else if (state.status !== "unauthorized") {
      connectBoardStream();
    }
  }

  function stopTimer() {
    cancel?.();
    cancel = undefined;
  }

  function publish() {
    const next = JSON.stringify(state);
    if (next === published) return;
    published = next;
    onState({ ...state });
  }

  /** @param {{preserveOnNotFound?:boolean}} [options] */
  async function load(options = {}) {
    if (disposed || busy || state.status === "unauthorized") return;
    stopTimer();
    busy = true;
    const sequence = ++generation;
    active = new AbortController();
    const route = state.route;
    try {
      if (route.view === "not-found") {
        state = { ...state, status: "not-found" };
        connect();
        publish();
        return;
      }
      if (route.view === "board") {
        askedQueue = view?.() === "queue";
        const data = await (askedQueue ? api.queue : api.board)(active.signal);
        if (sequence !== generation) return;
        state = {
          ...state,
          status: "ready",
          board: data,
          issue: null,
          message: null,
        };
      } else {
        const data = await api.issue(route.number, active.signal);
        if (sequence !== generation) return;
        state = {
          ...state,
          status: "ready",
          issue: data,
          board: null,
          message: null,
        };
      }
      connect();
      publish();
    } catch (error) {
      if (sequence !== generation || disposed) return;
      const status = error instanceof ApiRequestError ? error.status : 0;
      if (status === 404 && options.preserveOnNotFound && state.issue) {
        connectBoardStream();
        publish();
        return;
      }
      state = {
        ...state,
        status:
          status === 401
            ? "unauthorized"
            : status === 404
              ? "not-found"
              : "error",
        board: null,
        issue: null,
        message:
          status === 401
            ? "Open the link printed by patchmill serve."
            : "Could not load data.",
      };
      if (status === 401) closeStream();
      else connectBoardStream();
      publish();
    } finally {
      if (sequence === generation) {
        busy = false;
        if (pendingReload && !disposed && state.status !== "unauthorized") {
          pendingReload = false;
          void load();
        } else if (
          !disposed &&
          state.status !== "unauthorized" &&
          state.route.view === "board" &&
          visible()
        )
          cancel = clock.after(
            state.board?.queue?.pending ? 2000 : 15000,
            () => {
              void load();
            },
          );
      }
    }
  }

  return {
    /** @param {Route} route */ async navigate(route) {
      stopTimer();
      if (streamKind === "issue") connectBoardStream();
      active?.abort();
      generation++;
      busy = false;
      pendingReload = false;
      issueStreamFailed = false;
      state = {
        route,
        status: "loading",
        board: null,
        issue: null,
        message: null,
      };
      publish();
      await load();
    },
    /** Reconnect the live issue stream, so a newly saved name is listed. */
    rename() {
      // The same name again would make others see a leave and a join.
      if (
        !stream ||
        streamKind !== "issue" ||
        (name?.() ?? null) === streamName
      )
        return;
      closeStream();
      connectIssueStream();
      publish();
    },
    /** Request a reload, queuing one follow-up fetch if a load is already busy. */
    reload() {
      if (disposed || state.status === "unauthorized") return;
      if (busy) {
        pendingReload = true;
        return;
      }
      void load();
    },
    /** Load what the new board view needs. The board stays on the page. */
    viewChanged() {
      if (
        disposed ||
        state.route.view !== "board" ||
        (view?.() === "queue") === askedQueue
      )
        return;
      active?.abort();
      generation++;
      busy = false;
      pendingReload = false;
      if (askedQueue && state.board) {
        // The order is old when the reader comes back.
        state.board = { ...state.board, queue: undefined };
        publish();
      }
      void load();
    },
    async retry() {
      issueStreamFailed = false;
      await load();
    },
    visibilityChanged() {
      stopTimer();
      if (visible() && state.route.view === "board") void load();
    },
    dispose() {
      disposed = true;
      pendingReload = false;
      closeStream();
      generation++;
      active?.abort();
      stopTimer();
    },
  };
}
