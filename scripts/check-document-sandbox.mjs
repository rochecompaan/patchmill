// Real-browser check that an Issue document frame is isolated:
// CHROMIUM=/path/to/chromium node scripts/check-document-sandbox.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";

const ID = "design-0123456789ab";
const PAGE = "docs/specs/probe-system-design-page.html";
const FILE = `/files/issues/210/${ID}`;
const PROBE = `<!doctype html><title>probe</title><p id="p">probe</p><script type="importmap">
{ "imports": { "probe": "data:text/javascript,export default 'ran'" } }
</script><script type="module">
(async () => {
  const results = {};
  try { results.module = (await import("probe")).default; }
  catch { results.module = "threw"; }
  try { results.cookie = document.cookie; } catch { results.cookie = "threw"; }
  try { const r = await fetch("/api/board"); results.fetch = r.status; }
  catch { results.fetch = "threw"; }
  try { results.parent = parent.document.title; } catch { results.parent = "threw"; }
  results.origin = self.origin;
  window.results = results;
})();
</script>`;

/** The approval question and the page's path. The last checks replace them. */
const approval = (version, path = PAGE) =>
  `Approve the spec for issue #210?\n\n  System design   ${path} (version ${version})\n  Branch   agent/issue-210-x @ 0123456`;
let title = approval("1a2b3c4");
let pagePath = PAGE;

const sample = createSampleRunDataSource();
const timers = [];
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  source: {
    ...sample,
    async snapshot(selection) {
      const snapshot = await sample.snapshot(selection);
      const detail = snapshot.details["210"];
      if (!detail) return { ...snapshot, source: "live" };
      return {
        ...snapshot,
        source: "live",
        sessions: true,
        details: {
          ...snapshot.details,
          210: {
            ...detail,
            session: {
              id: "probe",
              startedAt: "2026-12-28T09:00:00.000Z",
              state: "question",
              status: null,
              question: {
                id: "approve",
                kind: "select",
                title,
                message: null,
                options: ["Approve", "Request changes"],
              },
              ended: null,
              entries: [],
            },
            artifacts: [
              ...detail.artifacts,
              pagePath && {
                id: ID,
                kind: "design",
                title: "Probe page",
                path: pagePath,
                commit: "0123456",
                version: "1a2b3c4",
                location: "On local branch agent/issue-210-x. Not pushed yet.",
                draft: true,
                sourceUrl: null,
                preview: { kind: "page", url: FILE },
              },
            ].filter(Boolean),
          },
        },
      };
    },
    // Like a live run: a header update every 300 ms re-renders the page.
    subscribe({ issue }, listener) {
      let n = 1;
      void this.snapshot({ issue }).then((snapshot) => {
        const detail = snapshot.details[String(issue)];
        if (!detail) return listener({ kind: "unavailable", id: "0-1" });
        listener({
          kind: "reset",
          id: `0-${n}`,
          issue: { schemaVersion: 1, ...snapshot, issue: detail },
        });
        const { thread: _thread, session: _session, ...header } = detail;
        timers.push(
          setInterval(
            () =>
              listener({
                kind: "header",
                id: `0-${++n}`,
                header,
                syncedAt: new Date().toISOString(),
              }),
            300,
          ),
        );
      });
      return () => timers.splice(0).forEach(clearInterval);
    },
    async documentFile(issue, id) {
      return issue === 210 && id === ID
        ? {
            body: Buffer.from(PROBE),
            contentType: "text/html; charset=utf-8",
          }
        : null;
    },
  },
});
const profile = await fs.mkdtemp("/tmp/patchmill-sandbox-chrome-");
const browser = spawn(
  process.env.CHROMIUM ?? "chromium",
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Chromium startup timed out")),
      15000,
    );
    let output = "";
    browser.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    browser.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    browser.once("exit", () => {
      clearTimeout(timer);
      reject(Error("Chromium exited"));
    });
  });
  socket = new WebSocket(endpoint);
  await once(socket, "open", { signal: AbortSignal.timeout(15000) });
  let id = 0;
  const pending = new Map();
  /** Execution contexts by session, with their frame IDs and origins. */
  const contexts = [];
  /** Sessions of out-of-process frames (sandboxed frames may get their own). */
  const children = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    }
    if (message.method === "Runtime.executionContextCreated")
      contexts.push({
        sessionId: message.sessionId,
        ...message.params.context,
      });
    if (
      message.method === "Target.attachedToTarget" &&
      message.params.targetInfo.type === "iframe"
    )
      children.push(message.params.sessionId);
  });
  function command(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        reject(Error(`${method} timed out`));
      }, 15000);
      pending.set(n, { resolve, reject, timer });
      socket.send(
        JSON.stringify({
          id: n,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  }
  async function open(url) {
    const { targetId } = await command("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await command("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    for (const method of ["Page.enable", "Runtime.enable"])
      await command(method, {}, sessionId);
    await command(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      sessionId,
    );
    await command("Page.navigate", { url }, sessionId);
    return sessionId;
  }
  async function evaluate(sessionId, expression, contextId) {
    const response = await command(
      "Runtime.evaluate",
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
        ...(contextId ? { contextId } : {}),
      },
      sessionId,
    );
    if (response.exceptionDetails)
      throw Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async function until(check, message) {
    const end = Date.now() + 10000;
    for (;;) {
      const value = await check().catch(() => undefined);
      if (value) return value;
      if (Date.now() > end) throw Error(`Timed out: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  // The token link sets the cookie and redirects to the page.
  const page = await open(server.url);
  await until(
    () => evaluate(page, "document.readyState === 'complete'"),
    "page load",
  );
  await evaluate(
    page,
    "localStorage.setItem('patchmill-name','Checker'); location.hash='#/issue/210'; location.reload(); true",
  );
  await until(
    () =>
      evaluate(
        page,
        `Boolean(document.querySelector('button[data-artifact-id="${ID}"]'))`,
      ),
    "system design chip",
  );
  await evaluate(
    page,
    `document.querySelector('button[data-artifact-id="${ID}"]').click(); true`,
  );
  const sandbox = await until(
    () =>
      evaluate(
        page,
        "document.querySelector('iframe.art-frame')?.getAttribute('sandbox')",
      ),
    "system design frame",
  );
  assert.equal(sandbox, "allow-scripts", "frame sandbox attribute");
  // The page itself can call the API under the cookie; the frame must not.
  assert.equal(
    await evaluate(page, "fetch('/api/board').then((r) => r.status)"),
    200,
    "page API access",
  );
  const frame = await until(async () => {
    for (const child of children) {
      const results = await evaluate(
        child,
        "location.pathname === " + JSON.stringify(FILE) + " && window.results",
      ).catch(() => null);
      if (results) return results;
    }
    for (const context of contexts) {
      if (context.sessionId !== page || context.name) continue;
      const results = await evaluate(
        page,
        "location.pathname === " + JSON.stringify(FILE) + " && window.results",
        context.id,
      ).catch(() => null);
      if (results) return results;
    }
    return null;
  }, "frame results");
  assert.ok(
    frame.cookie === "threw" || frame.cookie === "",
    `frame cookie: ${frame.cookie}`,
  );
  assert.equal(frame.fetch, "threw", "frame fetch");
  assert.equal(frame.module, "ran", "frame data: module");
  assert.equal(frame.parent, "threw", "frame parent access");
  assert.equal(frame.origin, "null", "frame origin");

  // Live updates replace the chips. Focus must stay on the chip, and closing
  // the viewer must return focus to the chip that opened it.
  const chip = `button[data-artifact-id="${ID}"]`;
  const focusedChip = `document.activeElement?.matches?.('${chip}') ?? false`;
  await evaluate(page, `document.querySelector('${chip}') !== null`);
  await evaluate(
    page,
    "document.querySelector('#viewer').close(); new Promise((r) => setTimeout(r, 100))",
  );
  await evaluate(page, `document.querySelector('${chip}').focus(); true`);
  const rerendered = await evaluate(
    page,
    `new Promise((resolve) => { const old = document.querySelector('${chip}'); setTimeout(() => resolve(!old.isConnected), 1000); })`,
  );
  assert.ok(rerendered, "a header update re-renders the chips");
  assert.ok(await evaluate(page, focusedChip), "focus stays on the chip");
  await evaluate(page, `document.querySelector('${chip}').click(); true`);
  await until(
    () => evaluate(page, "document.querySelector('#viewer').open"),
    "viewer open",
  );
  await evaluate(page, "new Promise((r) => setTimeout(r, 1000))");
  await evaluate(
    page,
    "document.querySelector('#viewer .vw-close').click(); true",
  );
  await evaluate(page, "new Promise((r) => setTimeout(r, 100))");
  assert.ok(
    await evaluate(page, focusedChip),
    "closing the viewer returns focus to the chip",
  );

  // The approval question opens the page too, and gets the focus back.
  const ask = `.question-card button[data-artifact-id="${ID}"]`;
  await evaluate(page, `document.querySelector('${ask}').focus(); true`);
  await evaluate(page, `document.querySelector('${ask}').click(); true`);
  await until(
    () =>
      evaluate(
        page,
        "Boolean(document.querySelector('#viewer iframe.art-frame'))",
      ),
    "the page from the question",
  );
  await evaluate(page, "new Promise((r) => setTimeout(r, 1000))");
  await evaluate(
    page,
    "document.querySelector('#viewer .vw-close').click(); new Promise((r) => setTimeout(r, 100))",
  );
  assert.ok(
    await evaluate(page, `document.activeElement.matches('${ask}')`),
    "closing the viewer returns focus to the question's button",
  );

  // Only the system design page gets the wide panel.
  const resize = (width) =>
    command(
      "Emulation.setDeviceMetricsOverride",
      { width, height: 900, deviceScaleFactor: 1, mobile: false },
      page,
    );
  const panelWidth = async (artifact) => {
    await evaluate(
      page,
      `document.querySelector('button[data-artifact-id="${artifact}"]').click(); true`,
    );
    const width = await evaluate(
      page,
      "document.querySelector('#viewer').offsetWidth",
    );
    await evaluate(
      page,
      "document.querySelector('#viewer .vw-close').click(); true",
    );
    return width;
  };
  await resize(1600);
  assert.equal(await panelWidth(ID), 1440, "system design page width");
  assert.equal(await panelWidth("spec"), 860, "spec width");
  await resize(390);
  const fits = () =>
    evaluate(
      page,
      "document.documentElement.scrollWidth <= document.documentElement.clientWidth",
    );
  assert.ok(await fits(), "the issue fits a phone");
  assert.equal(
    await panelWidth(ID),
    390,
    "system design page width on a phone",
  );
  assert.ok(await fits(), "the open page fits a phone");

  // A question about another version, or no page, has no button for the page.
  // The web app can also have the page under another name, or not at all.
  for (const [other, path, warns] of [
    [approval("89abcde"), PAGE, true],
    [approval("1a2b3c4"), "docs/specs/renamed-system-design-page.html", true],
    [
      approval("1a2b3c4", "docs/specs/other-system-design-page.html"),
      null,
      true,
    ],
    ["Which option do you want?", PAGE, false],
  ]) {
    title = other;
    pagePath = path;
    await evaluate(page, "location.reload(); true");
    await until(
      () =>
        evaluate(
          page,
          `document.querySelector(".question-text")?.textContent === ${JSON.stringify(other)}`,
        ),
      "the other question",
    );
    assert.ok(await evaluate(page, `!document.querySelector('${ask}')`), other);
    assert.equal(
      await evaluate(
        page,
        `document.querySelector(".question-card").innerText.includes("may have changed")`,
      ),
      warns,
      other,
    );
  }

  // Opened as its own tab, the file still has an opaque origin.
  const tab = await open(server.origin + FILE);
  const top = await until(
    () => evaluate(tab, "window.results"),
    "top-level results",
  );
  assert.equal(top.origin, "null", "top-level origin");
  assert.ok(top.cookie === "threw" || top.cookie === "", "top-level cookie");
  assert.equal(top.fetch, "threw", "top-level fetch");
  assert.equal(top.module, "ran", "top-level data: module");
  console.log(
    "Document sandbox check passed: frame sandbox allow-scripts, opaque origin, no cookie, no API, no parent access, also as a top-level tab; chip focus survives live updates and returns after the viewer closes; the approval question opens the page.",
  );
} finally {
  socket?.close();
  const closed = once(browser, "close");
  browser.kill("SIGTERM");
  await closed;
  timers.splice(0).forEach(clearInterval);
  await server.close();
  await fs.rm(profile, { recursive: true, force: true });
}
