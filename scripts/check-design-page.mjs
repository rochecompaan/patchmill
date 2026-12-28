// Real-browser check of a built design page:
// CHROMIUM=/path/to/chromium node scripts/check-design-page.mjs
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renderPage } from "../skills/patchmill-design-page/scripts/render-page.mjs";
import { openBrowser } from "./browser-session.mjs";

const TABS = ["system", "domain", "rules", "files", "decisions"];
const example = JSON.parse(
  await fs.readFile(
    new URL(
      "../skills/patchmill-design-page/references/example.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const approved = structuredClone(example);
approved.system.boxes = approved.system.boxes.filter((b) => b.id !== "srcfile");
approved.system.links = approved.system.links.filter(
  (l) => l.from !== "srcfile" && l.to !== "srcfile",
);
const html = renderPage(example, approved);

const directory = await fs.mkdtemp(join(tmpdir(), "design-page-check-"));
const url = (name) => pathToFileURL(join(directory, name)).href;
await fs.writeFile(join(directory, "page.html"), html);
// An isolated frame has its own origin, so the page reports what it shows.
const report = `<script>
parent.postMessage(["h1", ".eyebrow", ".lead"].map(
  (s) => getComputedStyle(document.querySelector(s)).display), "*");
</script>`;
await fs.writeFile(
  join(directory, "framed.html"),
  html.replace("</body>", () => `${report}</body>`),
);
await fs.writeFile(
  join(directory, "viewer.html"),
  `<!doctype html><script>addEventListener("message", (e) => { window.shown = e.data; document.body.dataset.ready = ""; });</script><body><iframe sandbox="allow-scripts" src="framed.html"></iframe></body>`,
);

const browser = await openBrowser(url("page.html"));
const { evaluate, send, until, viewport } = browser;
const show = (selector) =>
  evaluate(
    `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).display`,
  );
const key = async (name) => {
  for (const type of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", { type, key: name, code: name });
};
const panels = () =>
  evaluate(
    `[...document.querySelectorAll("[role=tabpanel]")].filter((p) => p.offsetParent).map((p) => p.id)`,
  );

try {
  for (const width of [1408, 390]) {
    await viewport(width);
    await send("Page.navigate", { url: "about:blank" });
    await send("Page.navigate", { url: url("page.html") });
    await until(`document.querySelector("[aria-selected=true]")`);

    for (const tab of TABS) {
      await evaluate(`document.getElementById("t-${tab}").click()`);
      assert.deepEqual(await panels(), [tab]);
      assert.ok(
        await evaluate(
          `document.documentElement.scrollWidth <= document.documentElement.clientWidth`,
        ),
        `${tab} scrolls sideways at ${width}`,
      );
    }
    await key("ArrowRight");
    assert.deepEqual(await panels(), ["decisions"], "focus is not on a tab");
    await evaluate(`document.getElementById("t-decisions").focus()`);
    await key("ArrowRight");
    assert.deepEqual(await panels(), ["system"]);
    await key("ArrowLeft");
    assert.deepEqual(await panels(), ["decisions"]);
    await evaluate(`document.getElementById("t-system").click()`);

    for (const tab of ["system", "domain"])
      for (const mode of ["before", "after", "changes"]) {
        const { boxes, canvas } = await evaluate(`(() => {
          const d = document.querySelector('[data-diagram="${tab}"]');
          d.querySelector('[data-m="${mode}"]').click();
          const size = (e, ...names) => names.map((n) => Number(e.getAttribute(n)));
          return {
            boxes: [...d.querySelectorAll(".sd-box")].map((e) => size(e, "x", "y", "width", "height")),
            canvas: size(d.querySelector(".sd-canvas"), "width", "height"),
          };
        })()`);
        const at = `${tab} ${mode} at ${width}`;
        assert.ok(boxes.length > 1, at);
        for (const [i, [x, y, w, h]] of boxes.entries()) {
          assert.ok(x >= 0 && y >= 0, at);
          assert.ok(x + w <= canvas[0] && y + h <= canvas[1], at);
          for (const [x2, y2, w2, h2] of boxes.slice(i + 1))
            assert.ok(
              x + w <= x2 || x2 + w2 <= x || y + h <= y2 || y2 + h2 <= y,
              `boxes overlap: ${at}`,
            );
        }
      }

    // Colour alone must not tell a new link from a removed one.
    const signs = (mode) =>
      evaluate(`(() => {
        document.querySelector('#system [data-m="${mode}"]').click();
        return [...document.querySelectorAll("#system .sd-el")].map((e) => e.textContent[0]).join("");
      })()`);
    const marks = { new: "+", changed: "~", removed: "−" };
    assert.deepEqual(
      [...(await signs("changes"))].sort(),
      example.system.links.flatMap((l) => marks[l.state] ?? []).sort(),
    );
    assert.ok(
      await evaluate(
        `[...document.querySelectorAll("#system .sd-canvas [role=img]")].some((e) => /, new$/.test(e.getAttribute("aria-label")))`,
      ),
    );
    assert.doesNotMatch(await signs("after"), /[+~−]/);
    await signs("changes");

    const box = example.system.boxes.find((b) => b.note);
    await evaluate(
      `document.querySelector('#system [data-id="${box.id}"]').dispatchEvent(new MouseEvent("click", { bubbles: true }))`,
    );
    const words = (text) => text.replaceAll("`", "");
    assert.ok(
      (
        await evaluate(`document.querySelector("#system .sd-detail").innerText`)
      ).includes(words(box.note)),
    );

    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll("[role=tab]")].filter((t) => t.querySelector(".moved")).map((t) => t.id)`,
      ),
      ["t-system"],
    );
    const { nodes } = await send("Accessibility.getFullAXTree");
    const names = nodes
      .filter((n) => n.role?.value === "tab")
      .map((n) => n.name.value);
    assert.equal(names.length, TABS.length);
    assert.match(names[0], /changed since approval/);
    assert.ok(
      names.slice(1).every((n) => !n.includes("changed since approval")),
    );
    assert.equal(
      await evaluate(`document.querySelector("#system summary").innerText`),
      "2 changes since this design was approved",
    );
    assert.ok(
      await evaluate(
        `document.querySelector("#system summary .moved").offsetWidth > 0`,
      ),
    );
    assert.notEqual(await show("h1"), "none");
    assert.notEqual(await show(".eyebrow"), "none");
  }

  await send("Page.navigate", { url: url("viewer.html") });
  await until(`document.body?.dataset.ready !== undefined`);
  const [title, eyebrow, lead] = await evaluate("window.shown");
  assert.deepEqual([title, eyebrow], ["none", "none"]);
  assert.notEqual(lead, "none");

  const own = [
    "about:blank",
    ...["page", "viewer", "framed"].map((n) => url(`${n}.html`)),
  ];
  assert.deepEqual(
    browser.requests.map((r) => r.url).filter((u) => !own.includes(u)),
    [],
  );
  assert.deepEqual(browser.exceptions, []);
  console.log("Design page OK");
} finally {
  await browser.close();
  await fs.rm(directory, { recursive: true, force: true });
}
