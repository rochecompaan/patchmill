// Driver for the sandboxed Mermaid renderer frame (served by /mermaid-frame).
// It runs with an opaque origin and no network. The parent sends Mermaid
// source; the frame answers with SVG markup or an error message.
(() => {
  const mermaid = /** @type {any} */ (globalThis).mermaid;
  const base = {
    startOnLoad: false,
    securityLevel: "strict",
    theme: "neutral",
    htmlLabels: false,
    suppressErrorRendering: true,
    flowchart: { htmlLabels: false, useMaxWidth: false },
  };
  mermaid.initialize(base);
  // Give every diagram type a fixed intrinsic size, so the viewer can scroll
  // wide diagrams instead of scaling them down.
  /** @type {Record<string, unknown>} */
  const site = mermaid.mermaidAPI.getSiteConfig();
  /** @type {Record<string, object>} */
  const fixedSize = {};
  for (const [key, value] of Object.entries(site)) {
    if (value && typeof value === "object" && "useMaxWidth" in value)
      fixedSize[key] = {
        ...(key === "flowchart" ? base.flowchart : {}),
        useMaxWidth: false,
      };
  }
  mermaid.initialize({ ...base, ...fixedSize });

  let count = 0;
  let queue = Promise.resolve();

  /** @param {object} message */
  const reply = (message) => parent.postMessage(message, "*");

  /** @param {unknown} error */
  const errorText = (error) => {
    const raw =
      error && typeof error === "object" && "message" in error
        ? String(error.message)
        : String(error);
    const lines = raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    let text = lines[0] ?? "Unknown error";
    // A parse error says "Parse error on line N:" first and the detail last.
    if (text.endsWith(":") && lines.length > 1) text += ` ${lines.at(-1)}`;
    return text.slice(0, 200);
  };

  /** @param {string} markup */
  const toXml = (markup) => {
    const doc = new DOMParser().parseFromString(markup, "text/html");
    const svg = doc.querySelector("svg");
    if (!svg) throw new Error("Mermaid returned no SVG");
    const box = (svg.getAttribute("viewBox") ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    const width = box[2];
    const height = box[3];
    if (box.length === 4 && width && height && width > 0 && height > 0) {
      svg.setAttribute("width", String(Math.ceil(width)));
      svg.setAttribute("height", String(Math.ceil(height)));
    }
    svg.style.removeProperty("max-width");
    const title = svg.querySelector("title")?.textContent?.trim() ?? "";
    return { svg: new XMLSerializer().serializeToString(svg), title };
  };

  /** @param {string} id @param {string} source */
  const render = async (id, source) => {
    count += 1;
    const element = `mermaid-render-${count}`;
    try {
      const result = await mermaid.render(element, source);
      reply({ type: "rendered", id, ...toXml(result.svg) });
    } catch (error) {
      reply({ type: "failed", id, message: errorText(error) });
    } finally {
      for (const stale of [element, `d${element}`, `i${element}`])
        document.getElementById(stale)?.remove();
    }
  };

  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const data = event.data;
    if (
      !data ||
      data.type !== "render" ||
      typeof data.id !== "string" ||
      typeof data.source !== "string"
    )
      return;
    queue = queue.then(() => render(data.id, data.source));
  });

  reply({ type: "ready" });
})();
