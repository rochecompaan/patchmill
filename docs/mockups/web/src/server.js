// A pretend `patchmill serve`: fetch and EventSource answered in the page.
import { PROPOSED, data } from "mock/mode.js";

const { repository, issues, details, queue } = data;
const sockets = new Set();
const timers = new Map();
let serial = 0;
/** The model per issue; the default comes from the Pi settings. */
const models = new Map();
export const modelFor = (issue) => models.get(issue) ?? data.model;
export const modelName = ({ id, thinking }) =>
  `${data.models.find((m) => m.id === id)?.name ?? id} · ${thinking}`;

try {
  if (!localStorage.getItem("patchmill-name"))
    localStorage.setItem("patchmill-name", "roche");
} catch {
  /* The page asks for a name instead. */
}

/** The current client gets images as their alt text, as its parser does. */
function asSent(value) {
  if (PROPOSED) return value;
  return JSON.parse(JSON.stringify(value), (_, item) =>
    item?.kind === "image"
      ? { kind: "paragraph", content: [{ kind: "text", text: item.alt }] }
      : item,
  );
}
const envelope = () => ({
  schemaVersion: 1,
  repository,
  source: "live",
  revision: "mock-" + serial,
  syncedAt: new Date().toISOString(),
});
const reply = (body, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );

class MockEventSource extends EventTarget {
  constructor(url) {
    super();
    this.readyState = 0;
    this.issue = Number(/issues\/(\d+)/.exec(url)?.[1] ?? 0);
    this.who = new URLSearchParams(url.split("?")[1]).get("name");
    sockets.add(this);
    setTimeout(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
      this.emit("waits", { issues: waiting() });
      if (this.issue)
        this.emit("presence", {
          kind: "presence",
          people: [
            ...(this.who ? [{ name: this.who, typing: false }] : []),
            ...details[this.issue].participants
              .filter((name) => name !== this.who)
              .map((name) => ({ name, typing: false })),
          ],
        });
    }, 30);
  }
  emit(kind, value) {
    this.dispatchEvent(
      new MessageEvent(kind, { data: JSON.stringify(asSent(value)) }),
    );
  }
  close() {
    this.readyState = 2;
    sockets.delete(this);
  }
}
globalThis.EventSource = MockEventSource;

function waiting() {
  return issues
    .filter((i) => i.waits.length)
    .map((i) => ({
      issue: i.number,
      title: i.title,
      since: i.waits[0].startedAt,
      wait: i.waits[0],
      waits: i.waits,
    }));
}
function send(issue, kind, value) {
  for (const socket of sockets)
    if (socket.issue === issue)
      socket.emit(kind, { kind, id: String(++serial), ...value });
}
function sendSession(issue) {
  const { entries: _, ...session } = details[issue].session;
  send(issue, "session", { session });
}
function setState(issue, state, more = {}) {
  Object.assign(details[issue].session, { state, ...more });
  sendSession(issue);
}
function add(issue, entry) {
  const full = {
    id: `${issue}-m${++serial}`,
    at: new Date().toISOString(),
    ...entry,
  };
  details[issue].session.entries.push(full);
  send(issue, "session-entries", { entries: [full] });
}
const words = (text) => [
  { kind: "paragraph", content: [{ kind: "text", text }] },
];
const say = (issue, author, text) =>
  add(issue, {
    kind: "message",
    role: author === "agent" ? "agent" : "person",
    author,
    blocks: words(text),
    note: null,
  });
function later(issue, ms, fn) {
  clearTimeout(timers.get(issue));
  timers.set(issue, setTimeout(fn, ms));
}
function setStatus(issue, status, live) {
  const { summary } = details[issue];
  Object.assign(summary, { status, live, waits: [], waitingReason: null });
  for (const socket of sockets) socket.emit("waits", { issues: waiting() });
}
function sendHeader(issue) {
  const { thread: _t, session: _s, ...header } = details[issue];
  send(issue, "header", { header, syncedAt: new Date().toISOString() });
}

/** A started issue leaves its section, and the others move up. */
function leaveQueue(issue) {
  const is = (line) => line.issue === issue;
  if (queue.started.some(is)) return;
  for (const section of queue.sections)
    for (const kind of ["ready", "waiting"])
      section[kind] = section[kind].filter((line) => !is(line));
  queue.sections = queue.sections.filter(
    ({ ready, waiting }) => ready.length + waiting.length,
  );
  const ready = queue.sections.flatMap((section) => section.ready);
  for (const [at, line] of ready.entries()) line.place = at + 1;
  queue.next = ready[0]?.issue ?? null;
  queue.started.push({ issue, place: null, reason: null, waitsFor: null });
}

const actions = {
  start(issue, { author }) {
    const detail = details[issue];
    const now = new Date().toISOString();
    detail.run = {
      startedAt: detail.run?.startedAt ?? now,
      activeSince: now,
      finishedAt: null,
      outcome: "active",
      reason: null,
    };
    detail.session = {
      id: `s-${issue}-${++serial}`,
      startedAt: now,
      state: "starting",
      status: null,
      question: null,
      ended: null,
      entries: [],
    };
    detail.summary.column = "planning";
    leaveQueue(issue);
    detail.summary.phase ??= "brainstorm";
    detail.summary.step ??= "brainstorm";
    setStatus(issue, "working", true);
    sendHeader(issue);
    sendSession(issue);
    add(issue, {
      kind: "divider",
      tone: "neutral",
      text: `${author} started the session with ${modelName(modelFor(issue))}`,
    });
    later(issue, 900, () => {
      setState(issue, "replying");
      later(issue, 1600, () => {
        say(
          issue,
          "agent",
          "I read the issue and the code it names. Which part should work first?",
        );
        setState(issue, "idle");
      });
    });
  },
  messages(issue, { author, text }) {
    say(issue, author, text);
    setState(issue, "replying");
    later(issue, 1800, () => {
      say(issue, "agent", "Understood. I will take that into account.");
      setState(issue, "idle");
    });
  },
  "stop-reply"(issue) {
    clearTimeout(timers.get(issue));
    setState(issue, "idle");
  },
  pause(issue, { author }) {
    clearTimeout(timers.get(issue));
    details[issue].run.outcome = "paused";
    setStatus(issue, "paused", false);
    add(issue, {
      kind: "divider",
      tone: "neutral",
      text: `${author} paused the session`,
    });
    details[issue].thread.push(...details[issue].session.entries);
    send(issue, "thread", { after: null, entries: details[issue].thread });
    sendHeader(issue);
    setState(issue, "ended", {
      ended: { reason: "paused", message: "The session is paused." },
    });
  },
};

/** Proposed: change the model and thinking level of one issue. */
export function setModel(issue, next, author) {
  models.set(issue, next);
  const { session } = details[issue];
  if (session && session.state !== "ended")
    add(issue, {
      kind: "divider",
      tone: "neutral",
      text: `${author} switched to ${modelName(next)}`,
    });
}

function issueText(issue) {
  const { summary } = details[issue];
  const extra = data.extra[issue];
  const post = ({ author, at, blocks }) => ({ author, at, url: null, blocks });
  return {
    schemaVersion: 1,
    number: issue,
    title: summary.title,
    url: summary.url,
    hostName: "GitHub",
    description: post({ ...extra, at: extra.createdAt }),
    comments: extra.comments.map(post),
    readAt: new Date().toISOString(),
    stale: false,
  };
}

globalThis.fetch = async (path, init = {}) => {
  if (path === "/images/mark.svg") return new Response(data.mark);
  if (path === "/api/board") return reply({ ...envelope(), issues });
  if (path === "/api/queue") return reply({ ...envelope(), issues, queue });
  const match = /^\/api\/issues\/(\d+)(?:\/(.+))?$/.exec(path);
  const issue = Number(match?.[1]);
  if (!match || !details[issue])
    return reply({ error: { code: "not_found", message: "Not found." } }, 404);
  if (!match[2])
    return reply(
      asSent({ ...envelope(), sessions: true, issue: details[issue] }),
    );
  if (match[2] === "text") return reply(asSent(issueText(issue)));
  if (match[2].startsWith("session")) {
    const action = match[2].split("/")[1] ?? "start";
    actions[action]?.(issue, JSON.parse(init.body));
    return reply({ ok: true, duplicate: false });
  }
  return reply({ ok: true });
};
