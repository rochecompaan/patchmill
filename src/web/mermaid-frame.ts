import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { join } from "node:path";
import { setMermaidFrameHeaders } from "./response-headers.ts";

const FRAME_PATH = "/mermaid-frame";

type FramePage = {
  readonly body: Buffer;
  readonly etag: string;
  readonly scriptHashes: readonly string[];
};

/** `null`: the bundle is missing or cannot be inlined safely. */
const pages = new Map<string, Promise<FramePage | null>>();

class UnsafeScriptError extends Error {}

/**
 * Prepares a script body for an inline `<script>` element. A `</script` in
 * any letter case would end the element early, so it is escaped. A `<script`
 * could start a nested element in some parser states, so the page refuses it.
 */
function inlineScript(source: string): string {
  const text = source.replace(/\r\n?/g, "\n");
  if (/<script/i.test(text)) throw new UnsafeScriptError();
  return text.replace(/<\/(script)/gi, "<\\/$1");
}

function sha256Base64(text: string): string {
  return `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`;
}

async function buildPage(root: string): Promise<FramePage | null> {
  let bundle: string, driver: string;
  try {
    [bundle, driver] = await Promise.all([
      readFile(join(root, "vendor", "mermaid", "mermaid.min.js"), "utf8"),
      readFile(join(root, "web", "mermaid-frame.js"), "utf8"),
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let scripts: string[];
  try {
    scripts = [inlineScript(bundle), inlineScript(driver)];
  } catch (error) {
    if (error instanceof UnsafeScriptError) return null;
    throw error;
  }
  const html =
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Mermaid renderer</title>\n</head>\n<body>\n' +
    scripts.map((script) => `<script>${script}</script>\n`).join("") +
    "</body>\n</html>\n";
  const body = Buffer.from(html, "utf8");
  return {
    body,
    etag: `"${createHash("sha256").update(body).digest("hex")}"`,
    scriptHashes: scripts.map(sha256Base64),
  };
}

function framePage(root: string): Promise<FramePage | null> {
  let page = pages.get(root);
  if (!page) {
    page = buildPage(root);
    pages.set(root, page);
    // A read failure other than a missing file should not stick.
    page.catch(() => pages.delete(root));
  }
  return page;
}

function notFound(res: ServerResponse, method: string): void {
  const body = "Not found.";
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(method === "HEAD" ? undefined : body);
}

/** Serves /mermaid-frame. Returns false for other paths. */
export async function serveMermaidFrame(input: {
  path: string;
  method: string;
  headers: IncomingHttpHeaders;
  res: ServerResponse;
  root: string;
}): Promise<boolean> {
  const { path, method, headers, res, root } = input;
  if (path !== FRAME_PATH) return false;
  const page = await framePage(root);
  if (!page) {
    notFound(res, method);
    return true;
  }
  setMermaidFrameHeaders(res, page.scriptHashes);
  res.setHeader("ETag", page.etag);
  const match = headers["if-none-match"];
  if (
    typeof match === "string" &&
    match.split(",").some((tag) => tag.trim() === page.etag)
  ) {
    res.statusCode = 304;
    res.end();
    return true;
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Length", page.body.length);
  res.end(method === "HEAD" ? undefined : page.body);
  return true;
}
