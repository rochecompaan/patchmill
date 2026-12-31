// Real-browser check of a built system design page:
// CHROMIUM=/path/to/chromium node scripts/check-system-design-page.mjs
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pageProblems } from "../skills/patchmill-system-design-page/scripts/page-data.mjs";
import { renderPage } from "../skills/patchmill-system-design-page/scripts/render-page.mjs";
import { openBrowser } from "./browser-session.mjs";

const TABS = ["system", "domain", "rules", "files", "decisions"];
const example = JSON.parse(
  await fs.readFile(
    new URL(
      "../skills/patchmill-system-design-page/references/example.json",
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

const directory = await fs.mkdtemp(join(tmpdir(), "system-design-page-check-"));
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

const parallel = structuredClone(example);
const [first, ...others] = parallel.system.boxes;
const across = others.find((b) => b.lane !== first.lane);
const down = others.find((b) => b.lane === first.lane);
for (const [group, { id: to }] of Object.entries({ across, down })) {
  const from = first.id;
  parallel.system.links = parallel.system.links.filter(
    (l) => !(l.from === from && l.to === to),
  );
  parallel.system.links.push(
    { from, to, label: `${group} 1` },
    { from, to, label: `${group} 2` },
    { from, to, label: `${group} 3` },
    { from: to, to: from, label: `${group} back` },
  );
}
await fs.writeFile(
  join(directory, "parallel.html"),
  renderPage(parallel, null),
);

// The smallest diagrams, with as many links as the script allows.
const small = structuredClone(example);
const box = (id, lane) => ({
  id,
  lane,
  name: id,
  file: `${id}.ts`,
  kind: "module",
  state: "same",
});
const six = (from, to) =>
  ["1", "2", "3", "4", "5", "6"].map((n) => ({
    from,
    to,
    label: `${n} fourteen chr`,
  }));
// The last heading is wider than its boxes.
small.system.lanes = ["One", "Background job orchestration"];
small.system.boxes = [box("a", "One"), box("b", small.system.lanes[1])];
// Without members, a box and its title have their lines at one height.
small.system.links = six("a", "b");
small.system.links[1].fromRow = "@head";
small.domain.lanes = ["One"];
small.domain.boxes = [box("a", "One"), box("b", "One")];
small.domain.links = six("a", "b");
assert.deepEqual(pageProblems(small), []);
await fs.writeFile(join(directory, "small.html"), renderPage(small, null));

// Characters of double width need more space than the usual gutter.
const wide = structuredClone(small);
for (const tab of ["system", "domain"])
  for (const link of wide[tab].links)
    link.label = `${link.label[0]}${"設計文書確認".repeat(3).slice(0, 13)}`;
assert.deepEqual(pageProblems(wide), []);
await fs.writeFile(join(directory, "wide.html"), renderPage(wide, null));

// Changed links have bold labels, and removed ones are also italic.
const signed = structuredClone(small);
for (const tab of ["system", "domain"])
  for (const [i, link] of signed[tab].links.entries()) {
    link.state = ["new", "changed", "removed"][i % 3];
    link.label = `${i}☀☁☂☃☔天気情報を取得`;
  }
assert.deepEqual(pageProblems(signed), []);
await fs.writeFile(join(directory, "signed.html"), renderPage(signed, null));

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
    // The new box, its two signatures, and its link.
    assert.equal(
      await evaluate(`document.querySelector("#system summary").innerText`),
      "4 changes since this system design was approved",
    );
    assert.ok(
      await evaluate(
        `document.querySelector("#system summary .moved").offsetWidth > 0`,
      ),
    );
    assert.notEqual(await show("h1"), "none");
    assert.notEqual(await show(".eyebrow"), "none");
  }

  const overlap = (rects) =>
    rects.some((a, i) =>
      rects
        .slice(0, i)
        .some(
          (b) =>
            a.left < b.right &&
            b.left < a.right &&
            a.top < b.bottom - 0.5 &&
            b.top < a.bottom - 0.5,
        ),
    );
  // Several links between the same rows stay apart, in both directions.
  await viewport(1408);
  await send("Page.navigate", { url: url("parallel.html") });
  await until(`document.querySelector("#t-system")`);
  await evaluate(`document.getElementById("t-system").click()`);
  for (const group of ["across", "down"]) {
    const { lines, labels } = await evaluate(`(() => {
      const all = (s) => [...document.querySelectorAll("#system " + s)];
      return {
        lines: all(".sd-canvas [role=img]")
          .filter((e) => e.getAttribute("aria-label").includes(", ${group} "))
          .map((e) => e.querySelector("path").getAttribute("d")),
        labels: all(".sd-el")
          .filter((e) => e.textContent.startsWith("${group} "))
          .map((e) => e.getBoundingClientRect().toJSON()),
      };
    })()`);
    assert.equal(new Set(lines).size, 4, group);
    assert.equal(labels.length, 4, group);
    assert.ok(!overlap(labels), `${group} labels overlap`);
  }

  for (const name of ["small", "wide", "signed"]) {
    await send("Page.navigate", { url: url(`${name}.html`) });
    await until(`document.querySelector("#t-domain")`);
    for (const tab of ["system", "domain"]) {
      await evaluate(`document.getElementById("t-${tab}").click()`);
      await until(
        `document.querySelectorAll("#${tab} .sd-el").length === ${small.system.links.length}`,
      );
      const outside = await evaluate(`(() => {
      const labels = [...document.querySelectorAll("#${tab} .sd-el")];
      const svg = labels[0].ownerSVGElement.getBoundingClientRect();
      return labels
        .map((e) => [e.textContent, e.getBoundingClientRect()])
        .filter(([, r]) => !r.width || r.top < svg.top || r.bottom > svg.bottom || r.left < svg.left || r.right > svg.right)
        .map(([text]) => text);
    })()`);
      assert.deepEqual(outside, [], `${name} ${tab} labels leave the drawing`);
      assert.ok(
        await evaluate(`(() => {
        const heads = [...document.querySelectorAll("#${tab} .sd-lane text")];
        const svg = heads[0].ownerSVGElement.getBoundingClientRect();
        return heads.every((e) => e.getBoundingClientRect().right <= svg.right);
      })()`),
        `${name} ${tab} headings leave the drawing`,
      );
      const labels = await evaluate(
        `[...document.querySelectorAll("#${tab} .sd-el")].map((e) => e.getBoundingClientRect().toJSON())`,
      );
      assert.ok(!overlap(labels), `${name} ${tab} labels overlap`);
      const covered = await evaluate(`(() => {
      const rects = (css) => [...document.querySelectorAll("#${tab} " + css)].map((e) => e.getBoundingClientRect());
      const boxes = rects(".sd-box");
      return rects(".sd-el").filter((l) => boxes.some((b) => l.left < b.right && b.left < l.right && l.top < b.bottom && b.top < l.bottom)).length + (boxes.length === 2 ? 0 : 100);
    })()`);
      assert.equal(covered, 0, `${name} ${tab} labels cover a box`);
    }
  }

  await send("Page.navigate", { url: url("viewer.html") });
  await until(`document.body?.dataset.ready !== undefined`);
  const [title, eyebrow, lead] = await evaluate("window.shown");
  assert.deepEqual([title, eyebrow], ["none", "none"]);
  assert.notEqual(lead, "none");

  const own = [
    "about:blank",
    ...["page", "viewer", "framed", "parallel", "small", "wide", "signed"].map(
      (n) => url(`${n}.html`),
    ),
  ];
  assert.deepEqual(
    browser.requests.map((r) => r.url).filter((u) => !own.includes(u)),
    [],
  );
  assert.deepEqual(browser.exceptions, []);
  console.log("System design page OK");
} finally {
  await browser.close();
  await fs.rm(directory, { recursive: true, force: true });
}
