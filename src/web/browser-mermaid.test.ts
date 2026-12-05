import assert from "node:assert/strict";
import { test } from "node:test";
import { createMermaidRenderer } from "../../web/mermaid.js";

type Message = { type: string; id?: string; source?: string };

function memoryPort() {
  const posts: Message[] = [];
  let handler: ((message: unknown) => void) | null = null;
  let listens = 0;
  return {
    posts,
    get listens() {
      return listens;
    },
    port: {
      post(message: object) {
        posts.push(message as Message);
      },
      listen(next: (message: unknown) => void) {
        listens += 1;
        handler = next;
        return () => {
          handler = null;
        };
      },
    },
    deliver(message: unknown) {
      handler?.(message);
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Marks a promise so a test can tell whether it settled. */
function track<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T } = { done: false };
  void promise.then((value) => {
    state.done = true;
    state.value = value;
  });
  return state;
}

test("listens at creation and waits for ready", async () => {
  const m = memoryPort();
  createMermaidRenderer(m.port).render("a");
  assert.equal(m.listens, 1);
  await settle();
  assert.equal(m.posts.length, 0);
  m.deliver({ type: "ready" });
  await settle();
  assert.equal(m.posts.length, 1);
  assert.equal(m.posts[0]!.type, "render");
  assert.equal(m.posts[0]!.source, "a");
  assert.equal(typeof m.posts[0]!.id, "string");
});

test("one request in flight", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const a = renderer.render("a");
  void renderer.render("b");
  await settle();
  assert.deepEqual(
    m.posts.map((p) => p.source),
    ["a"],
  );
  m.deliver({ type: "rendered", id: m.posts[0]!.id, svg: "<svg/>", title: "" });
  await a;
  await settle();
  assert.deepEqual(
    m.posts.map((p) => p.source),
    ["a", "b"],
  );
});

test("resolves a rendered reply", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const result = renderer.render("a");
  await settle();
  m.deliver({
    type: "rendered",
    id: m.posts[0]!.id,
    svg: "<svg></svg>",
    title: "T",
  });
  assert.deepEqual(await result, { svg: "<svg></svg>", title: "T" });
});

test("resolves a failed reply as an error", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const result = renderer.render("a");
  await settle();
  m.deliver({ type: "failed", id: m.posts[0]!.id, message: "Parse error" });
  assert.deepEqual(await result, { error: "Parse error" });
});

test("ignores replies that do not match", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const result = track(renderer.render("a"));
  await settle();
  const id = m.posts[0]!.id;
  for (const reply of [
    { type: "rendered", id: "other", svg: "<svg/>", title: "" },
    { type: "rendered", id, title: "" },
    { type: "rendered", id, svg: "<script>", title: "" },
    { type: "failed", id: "other", message: "x" },
    null,
    "rendered",
  ])
    m.deliver(reply);
  await settle();
  assert.equal(result.done, false);
  m.deliver({ type: "rendered", id, svg: "<svg/>", title: "ok" });
  await settle();
  assert.deepEqual(result.value, { svg: "<svg/>", title: "ok" });
});

test("same source twice posts once", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const first = renderer.render("a");
  const second = renderer.render("a");
  await settle();
  assert.equal(m.posts.length, 1);
  m.deliver({ type: "rendered", id: m.posts[0]!.id, svg: "<svg/>", title: "" });
  assert.deepEqual(await first, { svg: "<svg/>", title: "" });
  assert.deepEqual(await second, { svg: "<svg/>", title: "" });
  assert.deepEqual(await renderer.render("a"), { svg: "<svg/>", title: "" });
  assert.equal(m.posts.length, 1);
});

test("failed results are not cached", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const first = renderer.render("a");
  await settle();
  m.deliver({ type: "failed", id: m.posts[0]!.id, message: "x" });
  await first;
  void renderer.render("a");
  await settle();
  assert.equal(m.posts.length, 2);
});

test("request timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const a = renderer.render("a");
  const b = renderer.render("b");
  await settle();
  t.mock.timers.tick(10_000);
  assert.deepEqual(await a, { error: "The diagram did not render in time." });
  assert.deepEqual(await b, {
    error: "The diagram renderer stopped responding.",
  });
  assert.deepEqual(await renderer.render("c"), {
    error: "The diagram renderer stopped responding.",
  });
  assert.equal(m.posts.length, 1);
});

test("each timeout covers one render", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const results = ["a", "b", "c"].map((source) => renderer.render(source));
  for (let index = 0; index < 3; index += 1) {
    await settle();
    t.mock.timers.tick(6_000);
    m.deliver({
      type: "rendered",
      id: m.posts[index]!.id,
      svg: "<svg/>",
      title: String(index),
    });
  }
  assert.deepEqual(await Promise.all(results), [
    { svg: "<svg/>", title: "0" },
    { svg: "<svg/>", title: "1" },
    { svg: "<svg/>", title: "2" },
  ]);
});

test("start timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  const a = renderer.render("a");
  t.mock.timers.tick(10_000);
  assert.deepEqual(await a, { error: "The diagram renderer did not start." });
  assert.deepEqual(await renderer.render("b"), {
    error: "The diagram renderer did not start.",
  });
  m.deliver({ type: "ready" });
  await settle();
  assert.equal(m.posts.length, 0);
});

test("cache keeps at most 50 entries", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  for (let index = 0; index < 51; index += 1) {
    const result = renderer.render(`s${index}`);
    await settle();
    m.deliver({
      type: "rendered",
      id: m.posts.at(-1)!.id,
      svg: "<svg/>",
      title: "",
    });
    await result;
  }
  assert.equal(m.posts.length, 51);
  void renderer.render("s50");
  await settle();
  assert.equal(m.posts.length, 51);
  void renderer.render("s0");
  await settle();
  assert.equal(m.posts.length, 52);
});

test("dispose stops listening", async () => {
  const m = memoryPort();
  const renderer = createMermaidRenderer(m.port);
  m.deliver({ type: "ready" });
  const a = renderer.render("a");
  await settle();
  const id = m.posts[0]!.id;
  renderer.dispose();
  assert.deepEqual(await a, { error: "The diagram renderer did not start." });
  m.deliver({ type: "rendered", id, svg: "<svg/>", title: "" });
  assert.deepEqual(await renderer.render("b"), {
    error: "The diagram renderer did not start.",
  });
});

test("a stopped renderer says so and stops listening", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const m = memoryPort();
  let unlistened = 0;
  const listen = m.port.listen;
  m.port.listen = (handler) => {
    const off = listen(handler);
    return () => {
      unlistened += 1;
      off();
    };
  };
  const renderer = createMermaidRenderer(m.port);
  assert.equal(renderer.stopped, false);
  m.deliver({ type: "ready" });
  const a = renderer.render("a");
  await settle();
  t.mock.timers.tick(10_000);
  await a;
  assert.equal(renderer.stopped, true);
  assert.equal(unlistened, 1);
});
