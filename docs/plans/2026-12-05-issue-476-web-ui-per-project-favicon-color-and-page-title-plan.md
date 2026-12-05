# Per-project favicon color and page title Implementation Plan

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each `patchmill serve` tab shows its repository name in the title and
a favicon color that comes from the repository name.

**Architecture:** A new browser module `web/project-identity.js` owns the
palette, the name-to-color hash, the title format, the mark recolor, and a small
`show(name)` controller with injected `setTitle`, `setIcon`, and `loadMark`.
`web/app.js` calls `show` from `render()`. The server adds `data:` to the app
page `img-src` and serves the new module.

**Tech Stack:** Browser ES modules with JSDoc types, Node `node:test` with
TypeScript test files, Chromium DevTools browser check.

**Spec:**
`docs/specs/2026-12-05-issue-476-web-ui-per-project-favicon-color-and-page-title-design.md`

**Inputs:**

- The spec above.
- Mockup:
  [`docs/mockups/2026-12-05-issue-476-project-tab-identity.html`](../mockups/2026-12-05-issue-476-project-tab-identity.html)
- The spec's "Visual explanation" section (inline Mermaid and pseudocode).

## Global Constraints

- Palette, in this exact order: `#3b82f6`, `#e5484d`, `#d9660a`, `#2b9a40`,
  `#8b5cf6`, `#0d9488`, `#d6409f`.
- Hash: lowercase the name, FNV-1a 32-bit over UTF-16 code units (basis
  `0x811c9dc5`, prime `0x01000193`, `Math.imul`), then MurmurHash3 `fmix32`,
  then `>>> 0`, then `% 7`.
- Title: `<short> · Patchmill` with `U+00B7` and one space on each side;
  `Patchmill` for a missing or blank name. `<short>` is the text after the last
  `/` of the trimmed name, or the trimmed name when that text is empty.
- Only `#c4a882` (any case) changes in the mark. Dots and eyes keep their
  colors.
- App profile CSP: `img-src 'self' data:`. Sample and document profiles do not
  change.
- No server API change. No change to `web/images/mark.svg` or the top-bar brand
  mark.
- The repository checks are `npm run lint` and `npm test`. `npm run test:web`
  needs Chromium (`CHROMIUM=/path`).

## Review Focus

1. Many renders with the same name: `show` must not call `setTitle`, `setIcon`,
   or `loadMark` again. Test in Task 1.
2. The name changes while the mark loads: a late result for the old name must
   not set the icon. Test in Task 1.
3. `loadMark` fails: the title still changes, the icon stays default, and a
   later new name tries again. Test in Task 1.
4. The real `web/images/mark.svg` loses its tan color in a later redesign: the
   recolor then does nothing in silence. Test in Task 1 reads the real file.
5. The browser blocks the `data:` icon under the CSP. The header test in Task 2
   (`response-headers.test.ts`) is the guard. The Chromium check in Task 3 reads
   only the `href`, so it cannot see a block. The Firefox manual check in Task 3
   covers the browser side.
6. A route change, an error, or a missing issue renders a state without
   repository data. The tab must keep its title and icon. The unit test in Task
   1 guards the transient states. The browser check in Task 3 confirms only that
   issue pages keep the repository in the title.

---

### Task 1: Project identity module

**Files:**

- Create: `web/project-identity.js`
- Test: `src/web/browser-project-identity.test.ts`

**Interfaces:**

- Consumes: nothing.
- Produces:
  - `export const PROJECT_COLORS: readonly string[]` (frozen, 7 entries).
  - `export function projectColor(name: string): string`
  - `export function pageTitle(name: string | null | undefined): string`
  - `export function recolorMark(svg: string, color: string): string`
  - `export function createProjectIdentity(deps: { setTitle(title: string): void; setIcon(href: string): void; loadMark(): Promise<string> }): { show(name: string | null | undefined): void }`

- [ ] **Step 1: Write the failing tests** in
      `src/web/browser-project-identity.test.ts`. Import from
      `../../web/project-identity.js`. Tests:

```ts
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
    const c = projectColor(`owner/repo-${i}`);
    assert.match(c, /^#[0-9a-f]{6}$/);
    assert.ok(PROJECT_COLORS.includes(c));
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
  for (const n of [undefined, null, "", "   "])
    assert.equal(pageTitle(n), "Patchmill");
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
  // fake deps record calls; loadMark resolves '<svg fill="#c4a882"/>'
  // show("rochecompaan/patchmill") three times, then await a tick.
  // Expect: titles == ["patchmill · Patchmill"]; loadMark called once;
  // icons == ["data:image/svg+xml," + encodeURIComponent('<svg fill="#d6409f"/>')].
  // Then show("example/sample"): loadMark still called once; last icon uses #8b5cf6.
});

test("show keeps the identity for states without repository data", async () => {
  // show("rochecompaan/patchmill"), settle, then show(undefined), show(""),
  // show("   "), and show("rochecompaan/patchmill") again.
  // Expect: titles length 1, icons length 1, loadMark called once.
});

test("show ignores a late mark for an old name", async () => {
  // loadMark returns a deferred promise. show("a/one"); show("b/two");
  // resolve the mark. Expect exactly one icon, colored projectColor("b/two").
});

test("show keeps the default icon when the mark fails and retries later", async () => {
  // loadMark rejects the first time, resolves the second time.
  // show("a/one"), settle -> title set, no icon. show("a/one") again -> no call.
  // show("b/two"), settle -> icon set for b/two.
  // loadMark called twice. No unhandled rejection.
});

test("show does nothing before a name", () => {
  // createProjectIdentity(...), then show(undefined), show(null), show(""),
  // show("  "): setTitle, setIcon, and loadMark are never called.
});
```

The last five tests are described in comments. Write them as real assertions
with fake `deps` that push to arrays. Use `await new Promise(setImmediate)` to
let promises settle ("settle" in the comments). Import `readFile` from
`node:fs/promises`.

- [ ] **Step 2: Run the test to see it fail**

Run: `node --test src/web/browser-project-identity.test.ts`

Expected: FAIL, the module `web/project-identity.js` does not exist.

- [ ] **Step 3: Implement `web/project-identity.js`**

Follow the spec sections "Color selection", "Title", "Mark recolor", and
"Project identity module". Use JSDoc types like `web/preferences.js`. Notes:

- A blank or missing trimmed name returns at once, with no call.
- `show` compares the trimmed name with the last name that it showed.
- Cache the pending `loadMark()` promise. On rejection, clear it, so that the
  next different name calls `loadMark` again. Catch the rejection; do not log to
  the console.
- Make the hash unsigned (`>>> 0`) before `% 7`. Under
  `noUncheckedIndexedAccess`, the palette lookup has type `string | undefined`;
  give `projectColor` a `string` result that passes `npm run check:types`.
- Guard stale loads: after the mark resolves, set the icon only if the name is
  still the latest name.
- Icon href: `"data:image/svg+xml," + encodeURIComponent(recolored)`.

- [ ] **Step 4: Run the test to see it pass**

Run: `node --test src/web/browser-project-identity.test.ts`

Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add web/project-identity.js src/web/browser-project-identity.test.ts
git commit -m "feat(web): add per-project favicon color and title module"
```

### Task 2: Serve the module and allow the data icon

**Files:**

- Modify: `src/web/assets.ts` (`publicFiles`)
- Modify: `src/web/response-headers.ts` (`policy`)
- Test: `src/web/response-headers.test.ts`, `src/web/assets.test.ts`

**Interfaces:**

- Consumes: the file `web/project-identity.js` from Task 1.
- Produces: `GET /project-identity.js` returns the module; the app page CSP
  contains `img-src 'self' data:`.

- [ ] **Step 1: Write the failing tests**

In `src/web/response-headers.test.ts`, inside the existing loop: for `/`, assert
`csp` matches `/img-src 'self' data:;/`. For `/preview`, assert `csp` matches
`/img-src 'self';/` and does not match `/img-src[^;]*data:/`.

In `src/web/assets.test.ts`, add an assertion in the existing style that
`readWebAsset(resolveWebRoot(), "/project-identity.js")` returns a body with
content type `text/javascript; charset=utf-8`. Read the file first and follow
its pattern.

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --test src/web/response-headers.test.ts src/web/assets.test.ts`

Expected: FAIL on the `img-src` match and on the missing asset.

- [ ] **Step 3: Implement**

- Add `"project-identity.js"` to `publicFiles` next to `"preferences.js"`.
- In `policy()`, use `img-src 'self' data:` only when the profile is `app`
  (`preview` is false). Keep the rest of the string the same.

- [ ] **Step 4: Run the tests to see them pass**

Run:
`node --test src/web/response-headers.test.ts src/web/assets.test.ts src/web/server-security.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/web/assets.ts src/web/response-headers.ts src/web/response-headers.test.ts src/web/assets.test.ts
git commit -m "feat(web): serve project identity and allow data favicons"
```

### Task 3: Connect the identity to the page

**Files:**

- Modify: `web/app.js` (imports and `render()`)
- Test: `scripts/check-serve-layout.mjs` (real-browser check)

**Interfaces:**

- Consumes: `createProjectIdentity` from Task 1; the served module and CSP from
  Task 2.
- Produces: no new interface.

- [ ] **Step 1: Add the failing browser check** in
      `scripts/check-serve-layout.mjs`, directly after the existing check "The
      API payload must own the repository name" (the server uses
      `example/sample`):

```js
await until(
  'document.querySelector("link[rel=icon]").href.startsWith("data:image/svg+xml,")',
);
const identity = await evaluate(
  `({title:document.title,icon:decodeURIComponent(document.querySelector("link[rel=icon]").href)})`,
);
evidence.push({ identity: { title: identity.title } });
check(
  identity.title === "sample · Patchmill",
  "The tab title must name the repository",
);
check(
  identity.icon.includes("#8b5cf6") && !/#c4a882/i.test(identity.icon),
  "The favicon must use the project color",
);
```

Also, after the existing navigation to `#/issue/173` and its `until` wait (near
the end of the script), add:

```js
check(
  (await evaluate("document.title")) === "sample · Patchmill",
  "The tab title must keep the repository on issue pages",
);
```

- [ ] **Step 2: Run it to see it fail**

Run: `CHROMIUM=$(command -v chromium) node scripts/check-serve-layout.mjs`

Expected: FAIL with `until` timeout on the icon expression, or the title check
fails. If no Chromium is available, record this step as skipped and depend on CI
(`.github/workflows/ci.yml` runs `npm run test:web` with Chromium).

- [ ] **Step 3: Wire it in `web/app.js`**

- Import `createProjectIdentity` from `./project-identity.js`.
- At start-up, create one identity: `setTitle: (t) => { document.title = t; }`,
  `setIcon: (href) => document.querySelector('link[rel="icon"]')?.setAttribute("href", href)`,
  `loadMark: async () => { const r = await fetch("/images/mark.svg"); if (!r.ok) throw Error(String(r.status)); return r.text(); }`.
- In `render()`, after the `#repository-name` update, call
  `identity.show(repository?.name)`.
- Do not change `web/index.html`; it keeps the default title and icon.

- [ ] **Step 4: Run the checks**

Run: `CHROMIUM=$(command -v chromium) npm run test:web`

Expected: all four browser scripts pass.

Run: `npm run lint && npm test`

Expected: PASS, no warnings.

- [ ] **Step 5: Manual check**

Run `patchmill serve --sample` and open it in Chromium and in Firefox. Expected:
the title is `patchmill · Patchmill` and the favicon is magenta (`#d6409f`). The
Firefox console shows no Content Security Policy violation. Reload. The color
stays the same. Open an issue and go back to the board. The title and favicon do
not change. If Firefox is not available, record the step as skipped in the pull
request.

- [ ] **Step 6: Commit**

```bash
git add web/app.js scripts/check-serve-layout.mjs
git commit -m "feat(web): show the repository in the tab title and favicon"
```

## Verification choice

The Testing Value Gate keeps unit tests for the hash, the title, the recolor of
the real mark, and the `show` rules. These are production behavior with clear
regressions. The CSP test guards a security boundary. The browser check proves
the parts work together in Chromium. No test asserts document text or static
configuration only.

## Visual explanation

Task order and the files each task owns:

```mermaid
flowchart LR
    T1["Task 1: web/project-identity.js + unit tests"] --> T2["Task 2: assets.ts publicFiles + CSP img-src data:"]
    T2 --> T3["Task 3: app.js render() wiring + browser check"]
```

```diff
 render()                       (web/app.js)
   renderPage(...)
   syncStatus.update(meta)
   #repository-name <- repository.name
+  identity.show(repository.name)
+    setTitle(pageTitle(name))
+    loadMark() once -> recolorMark -> setIcon(data:...)
```

## Planning review

### Pass 1: combined review of spec and plan

- Scope: this plan and the spec
  `docs/specs/2026-12-05-issue-476-web-ui-per-project-favicon-color-and-page-title-design.md`,
  at the start of implementation (no gate).
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base: `main` at `4ef5be42ac0b36d8a27a8babe3562e7330c0be6f`.
- Survey: see the spec's Planning review. The reviewer also checked that each
  path, symbol, and command in the plan exists, that the browser check anchors
  exist in `scripts/check-serve-layout.mjs`, and that TS tests can import the
  JSDoc-typed module under `check:types`.
- Findings:
  - B1 (blocker): Task 1 tested a reset to the defaults for a blank name.
    **Accepted:** Task 1 now has "show keeps the identity for states without
    repository data" and "show does nothing before a name". `DEFAULT_ICON` was
    removed. Task 3 checks the title after navigation to an issue. Review Focus
    item 6 was added.
  - S1: **Accepted:** Review Focus 5 names the header test as the CSP guard. The
    manual check covers the Firefox console and board/issue navigation.
  - S2: **Accepted:** Task 1 Step 3 notes `>>> 0` and the
    `noUncheckedIndexedAccess` type.
  - S3: **Accepted:** Task 1 caches the pending promise and clears it on
    rejection. The failure test settles between calls.
  - S4, S5: spec and mockup changes; see the spec's record.
- Limits: no tests were run, because the implementation does not exist yet.

### Pass 2: scoped confirmation

- Same reviewer agent, model, thinking, and base.
- Result: all corrections resolved. No new blocker. Two wording suggestions:
  - N1: Review Focus 6 overstated the browser check. **Accepted** with the
    reviewer's wording: the unit test guards the transient states.
  - N2: the Global Constraints hash line lacked `>>> 0`. **Accepted.** These two
    edits change no behavior and no task. They follow the reviewer's smallest
    corrections exactly.
- Specification body SHA-256 compared:
  `3e450e97e26eaaf4d99a17d7ee8028229926cbc4f11cd83646acd9901a2539cc`
- Final body SHA-256:
  `1cd4e03c61cdb8848fd2296d85076d62dddb95ac4bb12d774ce77c6b26f6ca30`
- Outcome: `ready`
