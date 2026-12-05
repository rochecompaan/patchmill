// Mermaid diagrams in the document viewer. Mermaid runs only in a sandboxed
// renderer frame (/mermaid-frame). This module sends Mermaid source to the
// frame, checks its replies, and shows each result as an image.

import { icon } from "./dom.js";
import { closeMermaidZoom, openMermaidZoom } from "./mermaid-zoom.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const CACHE_LIMIT = 50;
const NOT_STARTED = "The diagram renderer did not start.";
const TIMED_OUT = "The diagram did not render in time.";
const STOPPED = "The diagram renderer stopped responding.";

/**
 * @typedef {{ svg: string, title: string }} MermaidImage
 * @typedef {MermaidImage | { error: string }} MermaidResult
 * @typedef {{ post(message: object): void,
 *             listen(handler: (message: unknown) => void): () => void }} MermaidPort
 * @typedef {{ render(source: string): Promise<MermaidResult>, dispose(): void,
 *             readonly stopped: boolean }} MermaidRenderer
 * @typedef {{ id: string, source: string,
 *             resolvers: ((result: MermaidResult) => void)[] }} Job
 */

/**
 * Owns the frame protocol: it waits for `ready`, keeps one request in flight,
 * times out each request, accepts only replies for the pending request, and
 * caches successful results by source.
 * @param {MermaidPort} port
 * @param {{ timeoutMs?: number }} [options]
 * @returns {MermaidRenderer}
 */
export function createMermaidRenderer(port, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  /** @type {Map<string, MermaidImage>} */
  const cache = new Map();
  /** @type {Map<string, Job>} */
  const pending = new Map();
  /** @type {Job[]} */
  const queue = [];
  /** @type {Job | null} */
  let current = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let ready = false;
  /** @type {string | null} */
  let stopped = null;
  let count = 0;

  /** @param {Job} job @param {MermaidResult} result */
  const finish = (job, result) => {
    pending.delete(job.source);
    for (const resolve of job.resolvers) resolve(result);
  };

  /** @param {string} message */
  const stop = (message) => {
    if (stopped) return;
    stopped = message;
    clearTimeout(timer);
    unlisten();
    if (current) finish(current, { error: message });
    current = null;
    for (const job of queue.splice(0)) finish(job, { error: message });
  };

  const pump = () => {
    if (!ready || stopped || current) return;
    const job = queue.shift();
    if (!job) return;
    current = job;
    port.post({ type: "render", id: job.id, source: job.source });
    timer = setTimeout(() => {
      if (current !== job) return;
      current = null;
      finish(job, { error: TIMED_OUT });
      stop(STOPPED);
    }, timeoutMs);
  };

  /** @param {unknown} message */
  const receive = (message) => {
    if (stopped || !message || typeof message !== "object") return;
    const data = /** @type {Record<string, unknown>} */ (message);
    if (data.type === "ready") {
      if (ready) return;
      ready = true;
      clearTimeout(timer);
      pump();
      return;
    }
    const job = current;
    if (!job || data.id !== job.id) return;
    /** @type {MermaidResult} */
    let result;
    if (
      data.type === "rendered" &&
      typeof data.svg === "string" &&
      data.svg.startsWith("<svg")
    ) {
      result = {
        svg: data.svg,
        title: typeof data.title === "string" ? data.title : "",
      };
      cache.set(job.source, result);
      if (cache.size > CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    } else if (data.type === "failed" && typeof data.message === "string") {
      result = { error: data.message };
    } else return;
    clearTimeout(timer);
    current = null;
    finish(job, result);
    pump();
  };

  const unlisten = port.listen(receive);
  timer = setTimeout(() => {
    if (!ready) stop(NOT_STARTED);
  }, timeoutMs);

  return {
    render(source) {
      const hit = cache.get(source);
      if (hit) {
        cache.delete(source);
        cache.set(source, hit);
        return Promise.resolve({ ...hit });
      }
      if (stopped) return Promise.resolve({ error: stopped });
      return new Promise((resolve) => {
        const existing = pending.get(source);
        if (existing) {
          existing.resolvers.push(resolve);
          return;
        }
        count += 1;
        const job = { id: `m${count}`, source, resolvers: [resolve] };
        pending.set(source, job);
        queue.push(job);
        pump();
      });
    },
    dispose() {
      stop(NOT_STARTED);
    },
    /** After a timeout or `dispose`, every request fails; make a new renderer. */
    get stopped() {
      return stopped !== null;
    },
  };
}

/**
 * The production port: one hidden, sandboxed renderer frame. It creates the
 * frame on the first `listen`, so the frame loads only when a document needs
 * it, and it accepts messages only from that frame window. The renderer posts
 * only after the frame says `ready`, so the frame listens by then. Stopping
 * the listener removes the frame.
 * @param {Document} doc
 * @returns {MermaidPort}
 */
export function mermaidFramePort(doc) {
  /** @type {HTMLIFrameElement | null} */
  let frame = null;

  const create = () => {
    const element = doc.createElement("iframe");
    element.className = "md-mermaid-renderer";
    element.setAttribute("sandbox", "allow-scripts");
    element.setAttribute("aria-hidden", "true");
    element.tabIndex = -1;
    element.title = "Diagram renderer";
    element.src = "/mermaid-frame";
    doc.body.append(element);
    return element;
  };

  return {
    post(message) {
      // The frame has an opaque origin, so no narrower target origin exists.
      frame?.contentWindow?.postMessage(message, "*");
    },
    listen(handler) {
      frame ??= create();
      const target = frame;
      /** @param {MessageEvent} event */
      const onMessage = (event) => {
        if (event.source !== null && event.source === target.contentWindow)
          handler(event.data);
      };
      const view = doc.defaultView;
      view?.addEventListener("message", onMessage);
      return () => {
        view?.removeEventListener("message", onMessage);
        target.remove();
      };
    },
  };
}

const IMAGE_FAILED = "The diagram image could not be shown";
let sourceIds = 0;

/** @param {string} svg @param {string} name */
function svgSize(svg, name) {
  const root = /^<svg\b[^>]*>/.exec(svg)?.[0] ?? "";
  const match = new RegExp(`\\s${name}="(\\d+(?:\\.\\d+)?)"`).exec(root);
  return match ? Math.ceil(Number(match[1])) : 0;
}

/** @param {HTMLElement} figure @param {HTMLPreElement} pre @param {string} message */
function showFailure(figure, pre, message) {
  const doc = figure.ownerDocument;
  const note = doc.createElement("p");
  note.className = "md-mermaid-error";
  note.setAttribute("role", "note");
  note.textContent = `This diagram could not be rendered: ${message.replace(/\.+$/, "")}. The source is shown below.`;
  figure.querySelector(".md-mermaid-scroll")?.remove();
  pre.hidden = false;
  figure.insertBefore(note, pre);
  figure.dataset.state = "failed";
}

/**
 * @param {HTMLElement} figure @param {HTMLPreElement} pre
 * @param {HTMLImageElement} img
 */
function showDiagram(figure, pre, img) {
  const doc = figure.ownerDocument;
  const scroll = /** @type {HTMLElement} */ (
    figure.querySelector(".md-mermaid-scroll")
  );
  scroll.replaceChildren(img);
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "group");
  scroll.setAttribute("aria-label", `Diagram: ${img.alt}`);
  const expand = doc.createElement("button");
  expand.type = "button";
  expand.className = "md-mermaid-expand";
  expand.title = "Full screen";
  expand.setAttribute("aria-label", "Show diagram full screen");
  expand.append(icon(doc, "icon-expand"));
  expand.addEventListener("click", () => openMermaidZoom(img, expand));
  scroll.after(expand);
  sourceIds += 1;
  pre.id = `md-mermaid-source-${sourceIds}`;
  pre.classList.add("md-mermaid-source");
  pre.hidden = true;
  const bar = doc.createElement("div");
  bar.className = "md-mermaid-bar";
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "btn btn-sm";
  toggle.textContent = "Show source";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", pre.id);
  toggle.addEventListener("click", () => {
    const show = pre.hidden;
    pre.hidden = !show;
    toggle.textContent = show ? "Hide source" : "Show source";
    toggle.setAttribute("aria-expanded", String(show));
  });
  bar.append(toggle);
  figure.insertBefore(bar, pre);
  figure.dataset.state = "rendered";
}

/**
 * Replaces each pending diagram figure under `root` with its result: an image
 * of the SVG, or the source with an error note. After `release()`, results
 * change nothing, and every `blob:` URL this call created is revoked.
 * @param {ParentNode} root
 * @param {Pick<MermaidRenderer, "render">} renderer
 * @returns {{ release(): void }}
 */
export function hydrateMermaid(root, renderer) {
  let released = false;
  /** @type {Set<string>} */
  const urls = new Set();
  const doc = root.ownerDocument ?? /** @type {Document} */ (root);
  const figures = root.querySelectorAll(
    'figure.md-mermaid[data-state="pending"]',
  );
  for (const node of figures) {
    const figure = /** @type {HTMLElement} */ (node);
    const pre = figure.querySelector(":scope > pre");
    if (!(pre instanceof HTMLPreElement)) continue;
    void renderer.render(pre.textContent ?? "").then((result) => {
      if (released) return;
      if ("error" in result) {
        showFailure(figure, pre, result.error);
        return;
      }
      const url = URL.createObjectURL(
        new Blob([result.svg], { type: "image/svg+xml" }),
      );
      urls.add(url);
      const img = figure.ownerDocument.createElement("img");
      img.alt = result.title || "Mermaid diagram";
      const width = svgSize(result.svg, "width");
      const height = svgSize(result.svg, "height");
      if (width && height) {
        img.width = width;
        img.height = height;
      }
      img.src = url;
      img.decode().then(
        () => {
          if (!released) showDiagram(figure, pre, img);
        },
        () => {
          if (released) return;
          urls.delete(url);
          URL.revokeObjectURL(url);
          showFailure(figure, pre, IMAGE_FAILED);
        },
      );
    });
  }
  return {
    release() {
      released = true;
      closeMermaidZoom(doc, urls);
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
