import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { serveMermaidFrame } from "./mermaid-frame.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function fixtureRoot(t: TestContext, bundle?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "patchmill-mermaid-frame-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "web"), { recursive: true });
  await copyFile(
    join(repoRoot, "web", "mermaid-frame.js"),
    join(root, "web", "mermaid-frame.js"),
  );
  if (bundle !== undefined) {
    await mkdir(join(root, "vendor", "mermaid"), { recursive: true });
    await writeFile(join(root, "vendor", "mermaid", "mermaid.min.js"), bundle);
  }
  return root;
}

type Reply = {
  handled: boolean;
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
};

async function request(
  t: TestContext,
  root: string,
  path = "/mermaid-frame",
  method = "GET",
  headers: Record<string, string> = {},
): Promise<Reply> {
  let handled = false;
  const server = createServer((req, res) => {
    void serveMermaidFrame({
      path: req.url!,
      method: req.method!,
      headers: req.headers,
      res,
      root,
    }).then((result) => {
      handled = result;
      if (!result) {
        res.statusCode = 599;
        res.end();
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") assert.fail();
  const r = await fetch(`http://127.0.0.1:${address.port}${path}`, {
    method,
    headers,
  });
  const body = await r.text();
  return {
    handled,
    status: r.status,
    headers: Object.fromEntries(r.headers),
    body,
  };
}

function inlineScripts(body: string): string[] {
  return [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
}

function cspHashes(csp: string): string[] {
  const directive = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("script-src "))!;
  return directive
    .split(/\s+/)
    .slice(1)
    .map((token) => token.replace(/^'|'$/g, ""));
}

function sha256(text: string): string {
  return `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`;
}

test("serves the frame page with both scripts inline", async (t) => {
  const root = await fixtureRoot(t, "window.mermaid={};");
  const r = await request(t, root);
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-type"], "text/html; charset=utf-8");
  assert.ok(r.body.includes("window.mermaid={};"));
  assert.doesNotMatch(r.body, /<script[^>]*\ssrc=/i);
  assert.equal(inlineScripts(r.body).length, 2);
});

test("the CSP allows exactly the inline script hashes", async (t) => {
  const root = await fixtureRoot(t, "window.mermaid={};");
  const r = await request(t, root);
  const csp = r.headers["content-security-policy"] as string;
  assert.deepEqual(
    new Set(cspHashes(csp)),
    new Set(inlineScripts(r.body).map(sha256)),
  );
  assert.match(csp, /sandbox allow-scripts/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /style-src 'unsafe-inline'/);
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /allow-same-origin/);
});

test("revalidates with the ETag", async (t) => {
  const root = await fixtureRoot(t, "window.mermaid={};");
  const first = await request(t, root);
  assert.equal(first.headers["cache-control"], "private, no-cache");
  const etag = first.headers.etag as string;
  assert.match(etag, /^"[0-9a-f]{64}"$/);
  const second = await request(t, root, "/mermaid-frame", "GET", {
    "If-None-Match": etag,
  });
  assert.equal(second.status, 304);
  assert.equal(second.body, "");
});

test("HEAD has headers and no body", async (t) => {
  const root = await fixtureRoot(t, "window.mermaid={};");
  const r = await request(t, root, "/mermaid-frame", "HEAD");
  assert.equal(r.status, 200);
  assert.equal(r.body, "");
  assert.ok(r.headers["content-security-policy"]);
  assert.ok(Number(r.headers["content-length"]) > 0);
});

test("answers 404 when the bundle is missing", async (t) => {
  const root = await fixtureRoot(t);
  const r = await request(t, root);
  assert.equal(r.handled, true);
  assert.equal(r.status, 404);
});

test("ignores other paths", async (t) => {
  const root = await fixtureRoot(t, "window.mermaid={};");
  for (const path of ["/mermaid-frame/x", "/app.js"]) {
    const r = await request(t, root, path);
    assert.equal(r.handled, false, path);
    assert.equal(r.status, 599, path);
  }
});

test("inline scripts survive script-closing text and CRLF", async (t) => {
  const root = await fixtureRoot(
    t,
    'window.a="</SCRIPT>";\r\nwindow.mermaid={};',
  );
  const r = await request(t, root);
  assert.equal(r.status, 200);
  const scripts = inlineScripts(r.body);
  assert.equal(scripts.length, 2);
  assert.ok(
    scripts[0]!.includes('window.a="<\\/SCRIPT>";\nwindow.mermaid={};'),
  );
  assert.doesNotMatch(r.body, /\r/);
  const csp = r.headers["content-security-policy"] as string;
  assert.deepEqual(new Set(cspHashes(csp)), new Set(scripts.map(sha256)));
  const lastClose = r.body.toLowerCase().lastIndexOf("</script>");
  const closes = [...r.body.matchAll(/<\/script/gi)].map((m) => m.index);
  assert.equal(closes.length, 2);
  assert.ok(closes.every((index) => index <= lastClose));
});

test("refuses a bundle that contains a script tag", async (t) => {
  const root = await fixtureRoot(t, 'window.b="<Script>";window.mermaid={};');
  const r = await request(t, root);
  assert.equal(r.handled, true);
  assert.equal(r.status, 404);
});
