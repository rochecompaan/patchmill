import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  PROJECT_COLORS,
  createProjectIdentity,
  pageTitle,
  projectColor,
  recolorMark,
} from "../../web/project-identity.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const icon = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** Fake dependencies that record each call. */
function fakes(loadMark: () => Promise<string>) {
  const titles: string[] = [];
  const icons: string[] = [];
  let loads = 0;
  const identity = createProjectIdentity({
    setTitle: (title) => {
      titles.push(title);
    },
    setIcon: (href) => {
      icons.push(href);
    },
    loadMark: () => {
      loads++;
      return loadMark();
    },
  });
  return { identity, titles, icons, loads: () => loads };
}

test("projectColor is deterministic and maps fixed names", () => {
  assert.equal(projectColor("rochecompaan/patchmill"), "#d6409f");
  assert.equal(projectColor("rochecompaan/patchmill-test"), "#0d9488");
  assert.equal(projectColor("example/sample"), "#8b5cf6");
  assert.equal(projectColor("RocheCompaan/Patchmill"), "#d6409f");
  assert.deepEqual(PROJECT_COLORS, [
    "#3b82f6",
    "#e5484d",
    "#d9660a",
    "#2b9a40",
    "#8b5cf6",
    "#0d9488",
    "#d6409f",
  ]);
  assert.ok(Object.isFrozen(PROJECT_COLORS));
  for (let i = 0; i < 200; i++) {
    const color = projectColor(`owner/repo-${i}`);
    assert.match(color, /^#[0-9a-f]{6}$/);
    assert.ok(PROJECT_COLORS.includes(color));
  }
  // The hash spreads names over the whole palette.
  const seen = new Set(
    Array.from({ length: 200 }, (_, i) => projectColor(`owner/repo-${i}`)),
  );
  assert.equal(seen.size, 7);
});

test("pageTitle names the repository and falls back to Patchmill", () => {
  assert.equal(pageTitle("rochecompaan/patchmill"), "patchmill · Patchmill");
  assert.equal(pageTitle("  example/sample "), "sample · Patchmill");
  assert.equal(pageTitle("solo"), "solo · Patchmill");
  assert.equal(pageTitle("owner/"), "owner/ · Patchmill");
  for (const name of [undefined, null, "", "   "])
    assert.equal(pageTitle(name), "Patchmill");
});

test("recolorMark changes only the tan parts of the real mark", async () => {
  const svg = await readFile(
    new URL("../../web/images/mark.svg", import.meta.url),
    "utf8",
  );
  assert.match(svg, /#c4a882/i);
  const out = recolorMark(svg, "#3b82f6");
  assert.doesNotMatch(out, /#c4a882/i);
  assert.equal(out.split("#3b82f6").length - 1, svg.match(/#c4a882/gi)!.length);
  for (const kept of ["#08090b", "#39c96b", "#9a9590", "#ff4c4c"])
    assert.equal(out.split(kept).length, svg.split(kept).length);
  assert.equal(
    recolorMark('<a fill="#C4A882"/>', "#e5484d"),
    '<a fill="#e5484d"/>',
  );
});

test("show sets title and a recolored data icon once per name", async () => {
  const f = fakes(async () => '<svg fill="#c4a882"/>');
  for (let i = 0; i < 3; i++) f.identity.show("rochecompaan/patchmill");
  await settle();
  assert.deepEqual(f.titles, ["patchmill · Patchmill"]);
  assert.equal(f.loads(), 1);
  assert.deepEqual(f.icons, [icon('<svg fill="#d6409f"/>')]);
  f.identity.show("example/sample");
  await settle();
  assert.equal(f.loads(), 1);
  assert.deepEqual(f.titles, ["patchmill · Patchmill", "sample · Patchmill"]);
  assert.equal(f.icons.at(-1), icon('<svg fill="#8b5cf6"/>'));
  assert.equal(f.icons.length, 2);
});

test("show keeps the identity for states without repository data", async () => {
  const f = fakes(async () => '<svg fill="#c4a882"/>');
  f.identity.show("rochecompaan/patchmill");
  await settle();
  for (const name of [undefined, null, "", "   ", "rochecompaan/patchmill"])
    f.identity.show(name);
  await settle();
  assert.equal(f.titles.length, 1);
  assert.equal(f.icons.length, 1);
  assert.equal(f.loads(), 1);
});

test("show ignores a late mark for an old name", async () => {
  let resolve: (svg: string) => void = () => {};
  const mark = new Promise<string>((r) => {
    resolve = r;
  });
  const f = fakes(() => mark);
  f.identity.show("a/one");
  f.identity.show("b/two");
  resolve('<svg fill="#c4a882"/>');
  await settle();
  assert.equal(f.loads(), 1);
  assert.deepEqual(f.icons, [icon(`<svg fill="${projectColor("b/two")}"/>`)]);
  assert.deepEqual(f.titles, ["one · Patchmill", "two · Patchmill"]);
});

test("show keeps the default icon when the mark fails and retries later", async () => {
  let calls = 0;
  const f = fakes(async () => {
    if (calls++ === 0) throw Error("offline");
    return '<svg fill="#c4a882"/>';
  });
  f.identity.show("a/one");
  await settle();
  assert.deepEqual(f.titles, ["one · Patchmill"]);
  assert.deepEqual(f.icons, []);
  f.identity.show("a/one");
  await settle();
  assert.equal(f.loads(), 1);
  f.identity.show("b/two");
  await settle();
  assert.equal(f.loads(), 2);
  assert.deepEqual(f.icons, [icon(`<svg fill="${projectColor("b/two")}"/>`)]);
});

test("show does nothing before a name", async () => {
  const f = fakes(async () => '<svg fill="#c4a882"/>');
  for (const name of [undefined, null, "", "  "]) f.identity.show(name);
  await settle();
  assert.deepEqual(f.titles, []);
  assert.deepEqual(f.icons, []);
  assert.equal(f.loads(), 0);
});
