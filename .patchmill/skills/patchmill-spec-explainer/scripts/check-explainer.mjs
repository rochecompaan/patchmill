#!/usr/bin/env node
// Check a finished change explainer.
//
//   node check-explainer.mjs <page.html> [--allow-local-assets]
//
// Static checks: the page is one file. It loads nothing from the network and,
// unless --allow-local-assets is given, no local files either.
// Browser checks (headless Chromium, when installed): no page errors on load,
// after each diagram view, after clicking each diagram box, or after using each
// other button, checkbox, radio, select option, and range end; no diagram boxes
// overlap or leave the canvas. Keyboard use and deep links are not checked.
// The check writes only to a temp directory.
//
// Set CHROMIUM to choose the browser. Exit code 0 means every check that ran
// passed; the output says when the browser checks were skipped.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const allowLocal = args.includes("--allow-local-assets");
if (!file) {
  console.error(
    "usage: node check-explainer.mjs <page.html> [--allow-local-assets]",
  );
  process.exit(2);
}
const page = resolve(file);
const html = readFileSync(page, "utf8");
const problems = [];

// ---- static checks ----
const network = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const loaded = [
  ...html.matchAll(
    /<(script|img|iframe|audio|video|source|embed)\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi,
  ),
  ...html.matchAll(/<(link)\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/gi),
  ...[...html.matchAll(/url\(\s*["']?([^"')]+)/gi)].map((m) => [
    m[0],
    "url()",
    m[1],
  ]),
  ...[...html.matchAll(/@import\s+["']([^"']+)/gi)].map((m) => [
    m[0],
    "@import",
    m[1],
  ]),
];
for (const [, tag, url] of loaded) {
  if (url.startsWith("data:") || url.startsWith("#")) continue;
  if (network.test(url)) problems.push(`network ${tag}: ${url}`);
  else if (!allowLocal)
    problems.push(
      /^(script|link)$/i.test(tag)
        ? `not inline ${tag}: ${url} (run assemble.mjs)`
        : `loads a file, ${tag}: ${url} (inline it as data: or remove it)`,
    );
}
if (/<!--\s*include:/.test(html))
  problems.push("include marker left: run assemble.mjs");

// ---- browser checks ----
const probe = `<script>(function(){
const E=[];window.__checkErrors=E;
addEventListener("error",e=>E.push("error: "+(e.message||(e.target&&e.target.outerHTML)||"?")),true);
addEventListener("unhandledrejection",e=>E.push("rejection: "+String(e.reason)));
const ce=console.error;console.error=(...a)=>{E.push("console.error: "+a.join(" "));ce.apply(console,a)};
})()</script>`;
const driver = `<script>addEventListener("load",()=>setTimeout(()=>{
const E=window.__checkErrors,P=[];
const boxes=(d,view)=>{
  const svg=d.querySelector("svg.sd-canvas");if(!svg)return;
  const [,,W,H]=svg.getAttribute("viewBox").split(/\\s+/).map(Number);
  const B=[...svg.querySelectorAll(".sd-node")].map(g=>{const r=g.querySelector(".sd-box");
    return {id:g.dataset.id,x:+r.getAttribute("x"),y:+r.getAttribute("y"),w:+r.getAttribute("width"),h:+r.getAttribute("height")}});
  const g=6;
  B.forEach((a,i)=>{
    if(a.x<0||a.y<0||a.x+a.w>W||a.y+a.h>H)P.push(view+": box "+a.id+" leaves the canvas ("+W+"x"+H+")");
    for(const c of B.slice(i+1))
      if(a.x<c.x+c.w+g&&c.x<a.x+a.w+g&&a.y<c.y+c.h+g&&c.y<a.y+a.h+g)P.push(view+": boxes "+a.id+" and "+c.id+" overlap");
  });
};
const click=el=>el.dispatchEvent(new MouseEvent("click",{bubbles:true}));
let diagrams=0;
try{
  for(const d of document.querySelectorAll(".sd")){
    diagrams++;
    for(const b of d.querySelectorAll(".sd-seg button")){
      click(b);const view=(d.id||"diagram")+" "+b.dataset.m;boxes(d,view);
      for(const id of [...d.querySelectorAll(".sd-node")].map(n=>n.dataset.id)){
        const n=d.querySelector('.sd-node[data-id="'+CSS.escape(id)+'"]');if(n){click(n);click(n)}
      }
    }
    const first=d.querySelector(".sd-seg button[data-m=changes]");if(first)click(first);
  }
  for(const b of document.querySelectorAll("main button:not(.sd-seg button)"))click(b);
  for(const i of document.querySelectorAll("main input[type=checkbox],main input[type=radio]"))click(i);
  const fire=(el,t)=>el.dispatchEvent(new Event(t,{bubbles:true}));
  for(const s of document.querySelectorAll("main select"))
    for(const o of [...s.options]){s.value=o.value;fire(s,"input");fire(s,"change")}
  for(const r of document.querySelectorAll("main input[type=range]"))
    for(const v of [r.min||0,r.max||100,r.defaultValue]){r.value=v;fire(r,"input");fire(r,"change")}
}catch(x){E.push("check driver: "+x)}
const r={errors:E,layout:[...new Set(P)],diagrams};
document.body.setAttribute("data-check",btoa(unescape(encodeURIComponent(JSON.stringify(r)))));
},300))</script>`;

function findChromium() {
  const names = process.env.CHROMIUM
    ? [process.env.CHROMIUM]
    : ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];
  for (const name of names) {
    try {
      execFileSync(name, ["--version"], { stdio: "ignore", timeout: 20000 });
      return name;
    } catch {}
  }
  return null;
}

let browser = "skipped (no Chromium found; set CHROMIUM to choose one)";
const chromium = findChromium();
if (chromium) {
  // A self-contained page is checked from a private temp directory, so the
  // check writes nothing next to it. With --allow-local-assets, a sibling copy
  // keeps relative asset paths working.
  const tmpDir = allowLocal
    ? null
    : mkdtempSync(join(tmpdir(), "check-explainer-"));
  const tmp = tmpDir
    ? join(tmpDir, basename(page))
    : join(dirname(page), `.check-${process.pid}-${basename(page)}`);
  const withProbe = html
    .replace(/<head[^>]*>/i, (m) => m + probe)
    .replace(/<\/body>/i, driver + "</body>");
  writeFileSync(tmp, withProbe);
  try {
    const dom = execFileSync(
      chromium,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--virtual-time-budget=5000",
        "--dump-dom",
        `file://${tmp}`,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 90000,
        maxBuffer: 64 << 20,
      },
    );
    const m = dom.match(/data-check="([^"]+)"/);
    if (!m) problems.push("browser: the page never finished loading");
    else {
      const r = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
      problems.push(
        ...r.errors.map((e) => `page ${e}`),
        ...r.layout.map((p) => `layout ${p}`),
      );
      browser = `ran in ${chromium}; ${r.diagrams} diagram(s)`;
    }
  } catch (e) {
    problems.push(`browser: ${chromium} failed: ${e.message.split("\n")[0]}`);
  } finally {
    rmSync(tmpDir ?? tmp, { force: true, recursive: true });
  }
}

console.log(`static checks: ran`);
console.log(`browser checks: ${browser}`);
if (problems.length) {
  for (const p of problems) console.log(`FAIL ${p}`);
  process.exit(1);
}
console.log("OK");
