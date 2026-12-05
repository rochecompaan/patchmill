// Real-browser check of Mermaid diagrams in the document viewer:
// CHROMIUM=/path/to/chromium node scripts/check-mermaid-diagrams.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { startServeServer } from "../src/web/server.ts";
import { createServeAuth } from "../src/web/auth.ts";
import { createSampleRunDataSource } from "../src/web/sample-data.ts";
import { markdownBlocks } from "../src/web/markdown-blocks.ts";

const FLOWCHART = 'flowchart LR\n  A["Start here"] --> B[Review] --> C[Done]';
const WIDE = [
  "sequenceDiagram",
  ...Array.from(
    { length: 8 },
    (_, i) => `  participant P${i} as Participant number ${i}`,
  ),
  ...Array.from(
    { length: 7 },
    (_, i) => `  P${i}->>P${i + 1}: message from ${i} to ${i + 1}`,
  ),
].join("\n");
const INVALID = "stateDiagram-v2\n  Idle -> Running";
const HOSTILE =
  '%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n  A["<img src=x onerror=window.pwned=1>"] --> B\n  click A call alert()';
const MARKDOWN = [
  "# Probe spec",
  "Intro paragraph.",
  "```mermaid\n" + FLOWCHART + "\n```",
  "```mermaid\n" + FLOWCHART + "\n```",
  "```mermaid\nstateDiagram-v2\n  [*] --> Idle\n  Idle --> Running\n  Running --> [*]\n```",
  "```mermaid\n" + WIDE + "\n```",
  "```mermaid\n" + INVALID + "\n```",
  "```mermaid\n" + HOSTILE + "\n```",
  '```json\n{ "plain": true }\n```',
  "End of document.",
].join("\n\n");
// The hostile block is valid Mermaid: it renders, with its label as text.
const VALID = 5;

const sample = createSampleRunDataSource();
const server = await startServeServer({
  host: "127.0.0.1",
  port: 0,
  auth: createServeAuth(),
  source: {
    ...sample,
    async snapshot(selection) {
      const snapshot = await sample.snapshot(selection);
      const detail = snapshot.details["210"];
      if (!detail) return snapshot;
      return {
        ...snapshot,
        details: {
          ...snapshot.details,
          210: {
            ...detail,
            artifacts: detail.artifacts.map((a) =>
              a.kind === "spec"
                ? {
                    ...a,
                    title: "Probe spec",
                    preview: {
                      kind: "document",
                      blocks: markdownBlocks(MARKDOWN),
                    },
                  }
                : a,
            ),
          },
        },
      };
    },
  },
});
const serveHost = new URL(server.origin).host;
const profile = await fs.mkdtemp("/tmp/patchmill-mermaid-chrome-");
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
  /** Every URL any page or frame requested. */
  const requests = [];
  /** JavaScript dialogs that opened anywhere. */
  const dialogs = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    }
    if (message.method === "Network.requestWillBeSent")
      requests.push(message.params.request.url);
    if (message.method === "Page.javascriptDialogOpening")
      dialogs.push(message.params.message);
    if (
      message.method === "Target.attachedToTarget" &&
      message.params.targetInfo.type === "iframe"
    ) {
      const child = message.params.sessionId;
      void command("Network.enable", {}, child).catch(() => {});
      void command("Page.enable", {}, child).catch(() => {});
    }
  });
  function command(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        reject(Error(`${method} timed out`));
      }, 30000);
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
  // Probes installed before any page script: CSP violations and blob: URLs.
  const PROBE = `
    window.__csp = [];
    addEventListener("securitypolicyviolation", (e) =>
      window.__csp.push(e.violatedDirective + " " + e.blockedURI));
    window.__created = 0;
    window.__revoked = 0;
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    URL.createObjectURL = (o) => { window.__created++; return create(o); };
    URL.revokeObjectURL = (u) => { window.__revoked++; return revoke(u); };
  `;
  async function open(url, width, height) {
    const { targetId } = await command("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await command("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    for (const method of ["Page.enable", "Runtime.enable", "Network.enable"])
      await command(method, {}, sessionId);
    await command(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      sessionId,
    );
    await command(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: PROBE },
      sessionId,
    );
    await resize(sessionId, width, height);
    await command("Page.navigate", { url }, sessionId);
    return sessionId;
  }
  async function resize(sessionId, width, height) {
    await command(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: 1, mobile: width < 600 },
      sessionId,
    );
  }
  async function evaluate(sessionId, expression) {
    const response = await command(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (response.exceptionDetails)
      throw Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async function until(check, message, ms = 30000) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await check().catch(() => undefined);
      if (value) return value;
      if (Date.now() > end) throw Error(`Timed out: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  const chip = 'button[data-artifact-id="spec"]';
  async function openIssuePage(width, height) {
    const page = await open(server.url, width, height);
    await until(
      () => evaluate(page, "document.readyState === 'complete'"),
      "page load",
    );
    await evaluate(
      page,
      "localStorage.setItem('patchmill-name','Checker'); location.hash='#/issue/210'; location.reload(); true",
    );
    await until(
      () => evaluate(page, `Boolean(document.querySelector('${chip}'))`),
      "spec chip",
    );
    return page;
  }
  const settled = `(() => {
    const figures = [...document.querySelectorAll('#viewer figure.md-mermaid')];
    return figures.length > 0 && figures.every((f) => f.dataset.state !== 'pending');
  })()`;
  const figures = `[...document.querySelectorAll('#viewer figure.md-mermaid')]`;

  const page = await openIssuePage(1280, 900);
  await evaluate(page, `document.querySelector('${chip}').click(); true`);
  await until(() => evaluate(page, settled), "diagrams settle");

  const state = await evaluate(
    page,
    `${figures}.map((f) => {
      const img = f.querySelector('.md-mermaid-scroll img');
      return {
        state: f.dataset.state,
        src: img?.getAttribute('src') ?? null,
        width: img?.naturalWidth ?? 0,
        alt: img?.alt ?? null,
        note: f.querySelector('.md-mermaid-error')?.textContent ?? null,
        pre: f.querySelector('pre')?.textContent ?? null,
        preVisible: Boolean(f.querySelector('pre')?.checkVisibility()),
      };
    })`,
  );
  assert.equal(state.length, 6, "six Mermaid figures");
  for (const index of [0, 1, 2, 3, 5]) {
    const figure = state[index];
    assert.equal(figure.state, "rendered", `figure ${index} rendered`);
    assert.match(figure.src, /^blob:/, `figure ${index} blob URL`);
    assert.ok(figure.width > 0, `figure ${index} image decoded`);
    assert.equal(figure.preVisible, false, `figure ${index} source hidden`);
  }
  assert.notEqual(state[0].src, state[1].src, "each figure has its own URL");
  assert.equal(state[4].state, "failed", "invalid source fails");
  assert.match(state[4].note, /^This diagram could not be rendered: /);
  assert.match(state[4].note, /The source is shown below\.$/);
  assert.equal(state[4].pre, INVALID, "invalid source shown");
  assert.ok(state[4].preVisible, "invalid source visible");
  assert.equal(
    await evaluate(page, "typeof window.pwned"),
    "undefined",
    "no script from diagram labels",
  );
  assert.deepEqual(dialogs, [], "no dialog opened");
  const rest = await evaluate(
    page,
    `(() => {
      const body = document.querySelector('#viewer .md-body');
      const plain = [...body.querySelectorAll(':scope > pre')];
      return {
        json: plain.map((p) => p.textContent),
        end: body.textContent.includes('End of document.'),
      };
    })()`,
  );
  assert.deepEqual(rest.json, ['{ "plain": true }'], "json fence stays <pre>");
  assert.ok(rest.end, "the rest of the document renders");

  const layout = `(() => {
    const wide = ${figures}[3].querySelector('.md-mermaid-scroll');
    const body = document.querySelector('#viewer .vw-body');
    const article = body.querySelector('.md-body');
    const pad = getComputedStyle(body);
    const content =
      body.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
    return {
      fullWidth: Math.abs(article.getBoundingClientRect().width - content) <= 1,
      wideScrolls: wide.scrollWidth > wide.clientWidth,
      bodyFits: body.scrollWidth <= body.clientWidth,
      pageFits: document.scrollingElement.scrollWidth <= innerWidth,
    };
  })()`;
  assert.deepEqual(
    await evaluate(page, layout),
    { fullWidth: true, wideScrolls: true, bodyFits: true, pageFits: true },
    "desktop layout",
  );
  await resize(page, 390, 844);
  await evaluate(
    page,
    "new Promise((r) => requestAnimationFrame(() => r(true)))",
  );
  assert.deepEqual(
    await evaluate(page, layout),
    { fullWidth: true, wideScrolls: true, bodyFits: true, pageFits: true },
    "mobile layout",
  );

  const toggle = await evaluate(
    page,
    `(() => {
      const f = ${figures}[0];
      const button = f.querySelector('.md-mermaid-bar button');
      const before = [button.textContent, button.getAttribute('aria-expanded')];
      button.click();
      const pre = f.querySelector('pre');
      return {
        before,
        after: [button.textContent, button.getAttribute('aria-expanded')],
        controls: button.getAttribute('aria-controls') === pre.id,
        visible: pre.checkVisibility(),
      };
    })()`,
  );
  assert.deepEqual(toggle, {
    before: ["Show source", "false"],
    after: ["Hide source", "true"],
    controls: true,
    visible: true,
  });

  // Full-screen view of a rendered diagram.
  await resize(page, 1280, 900);
  assert.deepEqual(
    await evaluate(
      page,
      `${figures}.map((f) => Boolean(f.querySelector('.md-mermaid-expand')))`,
    ),
    [true, true, true, true, false, true],
    "an expand button on each rendered diagram only",
  );
  // A real click: Chrome groups modal dialogs opened without user activation,
  // and Escape then closes the whole group.
  const point = await evaluate(
    page,
    `(() => {
      const button = ${figures}[3].querySelector('.md-mermaid-expand');
      button.scrollIntoView({ block: 'center' });
      const r = button.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`,
  );
  for (const type of ["mousePressed", "mouseReleased"])
    await command(
      "Input.dispatchMouseEvent",
      { type, ...point, button: "left", clickCount: 1 },
      page,
    );
  const zoom = await evaluate(
    page,
    `(async () => {
      const f = ${figures}[3];
      const label = f.querySelector('.md-mermaid-expand').getAttribute('aria-label');
      const dialog = document.querySelector('dialog.mermaid-zoom');
      const img = dialog?.querySelector('img');
      await img?.decode();
      const body = dialog.querySelector('.mz-body');
      const box = img.getBoundingClientRect();
      const fit = {
        open: dialog.open,
        modal: dialog.matches(':modal'),
        same: img.getAttribute('src') === f.querySelector('.md-mermaid-scroll img').getAttribute('src'),
        title: dialog.querySelector('h2').textContent,
        fills: box.width >= innerWidth * 0.9 && box.right <= innerWidth && box.bottom <= innerHeight,
        noScroll: body.scrollWidth <= body.clientWidth && body.scrollHeight <= body.clientHeight,
        scrollArea: [body.tabIndex, body.getAttribute('role'), body.getAttribute('aria-label')],
      };
      const size = dialog.querySelector('[data-mz="size"]');
      const look = () => {
        const c = getComputedStyle(size);
        return [c.borderColor, c.backgroundColor, c.boxShadow].join('|');
      };
      const off = look();
      size.click();
      const actual = {
        label: size.textContent,
        pressed: size.getAttribute('aria-pressed'),
        looksPressed: look() !== off,
        scrolls: body.scrollWidth > body.clientWidth,
      };
      return { label, fit, actual };
    })()`,
  );
  assert.deepEqual(zoom, {
    label: "Show diagram full screen",
    fit: {
      open: true,
      modal: true,
      same: true,
      title: zoom.fit.title,
      fills: true,
      noScroll: true,
      scrollArea: [0, "group", `Diagram: ${zoom.fit.title}`],
    },
    actual: {
      label: "Actual size",
      pressed: "true",
      looksPressed: true,
      scrolls: true,
    },
  });
  assert.ok(zoom.fit.title.length > 0, "the full-screen view has a title");
  await command(
    "Input.dispatchKeyEvent",
    {
      type: "keyDown",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    },
    page,
  );
  await command(
    "Input.dispatchKeyEvent",
    { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
    page,
  );
  assert.deepEqual(
    await evaluate(
      page,
      `new Promise((r) => requestAnimationFrame(() => r({
        zoomOpen: document.querySelector('dialog.mermaid-zoom').open,
        viewerOpen: document.querySelector('#viewer').open,
        focus: document.activeElement === ${figures}[3].querySelector('.md-mermaid-expand'),
      })))`,
    ),
    { zoomOpen: false, viewerOpen: true, focus: true },
    "Escape closes only the full-screen view and returns focus",
  );
  // A tall diagram (the state diagram is portrait) must also fit on screen.
  assert.deepEqual(
    await evaluate(
      page,
      `(async () => {
        // Close one diagram and open another in the same task: the late
        // close event must not clear the new image.
        ${figures}[0].querySelector('.md-mermaid-expand').click();
        document.querySelector('dialog.mermaid-zoom [data-mz="close"]').click();
        const source = ${figures}[2].querySelector('.md-mermaid-scroll img');
        const expand = source.closest('figure').querySelector('.md-mermaid-expand');
        expand.click();
        await new Promise((r) => setTimeout(r, 50));
        const dialog = document.querySelector('dialog.mermaid-zoom');
        const img = dialog.querySelector('.mz-body img');
        await img.decode();
        const body = dialog.querySelector('.mz-body');
        const box = img.getBoundingClientRect();
        const result = {
          portrait: source.naturalHeight > source.naturalWidth,
          pressed: dialog.querySelector('[data-mz="size"]').getAttribute('aria-pressed'),
          inside: box.bottom <= innerHeight && box.right <= innerWidth,
          noScroll: body.scrollHeight <= body.clientHeight && body.scrollWidth <= body.clientWidth,
        };
        dialog.querySelector('[data-mz="close"]').click();
        await new Promise((r) => setTimeout(r, 50));
        return { ...result, closed: !dialog.open, focus: document.activeElement === expand };
      })()`,
    ),
    {
      portrait: true,
      pressed: "false",
      inside: true,
      noScroll: true,
      closed: true,
      focus: true,
    },
    "a tall diagram fits, the view reopens fitted, and the close button closes it",
  );

  assert.deepEqual(
    await evaluate(page, "window.__csp"),
    [],
    "no CSP violation in the app page",
  );

  // A released view: close the viewer while renders are pending, in a fresh
  // page with an empty renderer cache.
  const fresh = await openIssuePage(1280, 900);
  await evaluate(
    fresh,
    `document.querySelector('${chip}').click(); document.querySelector('#viewer').close(); true`,
  );
  await evaluate(fresh, "new Promise((r) => setTimeout(() => r(true), 3000))");
  assert.equal(
    await evaluate(fresh, "window.__created"),
    0,
    "no blob URL for a closed view",
  );
  await evaluate(fresh, `document.querySelector('${chip}').click(); true`);
  await until(() => evaluate(fresh, settled), "reopened diagrams settle");
  assert.equal(
    await evaluate(
      fresh,
      `${figures}.filter((f) => f.dataset.state === 'rendered').length`,
    ),
    VALID,
  );
  assert.equal(
    await evaluate(fresh, "window.__created"),
    VALID,
    "one blob URL per diagram in the open view only",
  );
  await evaluate(
    fresh,
    "document.querySelector('#viewer').close(); new Promise((r) => setTimeout(() => r(true), 100))",
  );
  assert.equal(
    await evaluate(fresh, "window.__revoked"),
    VALID,
    "closing the viewer revokes each blob URL",
  );
  assert.equal(
    await evaluate(
      fresh,
      "document.querySelectorAll('iframe.md-mermaid-renderer').length",
    ),
    1,
    "one renderer frame per page",
  );

  const foreign = requests.filter((url) => {
    if (url.startsWith("blob:") || url.startsWith("data:")) return false;
    try {
      return new URL(url).host !== serveHost;
    } catch {
      return true;
    }
  });
  assert.deepEqual(foreign, [], "no request leaves the serve host");
  assert.ok(
    requests.some((url) => url.endsWith("/mermaid-frame")),
    "the renderer frame loaded from serve",
  );
  console.log(
    "Mermaid diagram check passed: diagrams render as blob images, invalid source falls back with a note, hostile source runs no script, wide diagrams scroll inside the panel, the source toggle works, the full-screen view fits and closes, no CSP violation or foreign request, and a closed view creates no blob URL.",
  );
} finally {
  socket?.close();
  const closed = once(browser, "close");
  browser.kill("SIGTERM");
  await closed;
  await server.close();
  await fs.rm(profile, { recursive: true, force: true });
}
