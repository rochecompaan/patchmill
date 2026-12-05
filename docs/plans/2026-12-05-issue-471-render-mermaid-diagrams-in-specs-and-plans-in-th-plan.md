# Mermaid diagrams in the serve document viewer: implementation plan

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show fenced `mermaid` blocks in spec and plan documents as rendered
diagrams in the `patchmill serve` viewer, with Mermaid isolated in a sandboxed
renderer frame.

**Architecture:** `markdownBlocks` keeps the fence language. A new
`/mermaid-frame` route serves one HTML page with the vendored Mermaid bundle and
a driver inline, under a hash-based, sandboxed CSP. The viewer sends each
Mermaid source to one hidden renderer frame with `postMessage` and shows the
returned SVG as an `<img>` with a `blob:` URL. Failures keep the code block and
add a note.

**Tech stack:** Node 24 TypeScript (server), plain browser ES modules with JSDoc
types (`web/`), `node:test`, headless Chromium check scripts, GitHub Actions,
Nix.

**Spec:**
`docs/specs/2026-12-05-issue-471-render-mermaid-diagrams-in-specs-and-plans-in-th-design.md`

**Inputs:**

- The spec above.
- Mockup:
  [`docs/mockups/2026-12-05-issue-471-mermaid-diagrams.html`](../mockups/2026-12-05-issue-471-mermaid-diagrams.html)
- The spec's `## Visual explanation` (trust boundary diagram) and this plan's
  `## Visual explanation`.

## Global constraints

- Mermaid version: `12.4.1`, from `dist/mermaid.min.js` in the npm tarball,
  unchanged. Vendored in `vendor/mermaid/`. Not an npm dependency.
- `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, and `npmDepsHash`
  do not change.
- App CSP: only change is `img-src 'self' blob:`. `script-src` and `style-src`
  stay as they are.
- No auth exemption. `/mermaid-frame` passes the same host, origin, and cookie
  checks as every route.
- Renderer frame: `sandbox="allow-scripts"` only. Frame CSP exactly as in the
  spec section "Renderer frame route".
- Mermaid config: `startOnLoad: false`, `securityLevel: "strict"`,
  `theme: "neutral"`, `htmlLabels: false`, `useMaxWidth: false`.
- Request timeout and ready timeout: 10 000 ms default. Result cache: 50
  entries.
- Error note copy:
  `This diagram could not be rendered: <message>. The source is shown below.`
  Start failure message: `The diagram renderer did not start.` Timeout messages:
  `The diagram did not render in time.` and
  `The diagram renderer stopped responding.` Image failure message:
  `The diagram image could not be shown`. Image alt fallback: `Mermaid diagram`.
  Toggle labels: `Show source` and `Hide source`.
- Diagrams render only in the document viewer (`web/artifacts.js`). Thread views
  keep plain `<pre>`.
- When npm metadata changes, rerun the Nix build (`AGENTS.md`). This plan does
  not change npm metadata, but `nix/package.nix` changes, so run the Nix build.

## Review focus

- A document with the same Mermaid source twice: both figures show a diagram,
  each with its own `blob:` URL. Test in Task 4 (one post, two results) and Task
  5 (browser check).
- The viewer closes or re-renders while a render is pending: a late reply must
  not change the old view or create a `blob:` URL. Closing the dialog does not
  detach the article, so `hydrateMermaid` uses a released flag. Browser check in
  Task 5.
- Hostile source: `%%{init: {"securityLevel":"loose"}}%%`, `click` callbacks,
  and HTML in labels. No script runs in the app page. Browser check in Task 5.
- Mermaid hangs or the frame never starts (for example, a packaging error gives
  a 404 for `/mermaid-frame`): every block falls back to code with a note. Tests
  in Task 4. Packaged route check in Task 6.
- Fence info strings such as ` ```Mermaid title="x" ` and `~~~mermaid`: they are
  Mermaid blocks. ` ```mermaidx ` is not. Tests in Task 1.

---

### Task 1: Keep the fence language on code blocks

**Files:**

- Modify: `src/web/api-types.ts` (code variant of `TextBlock`, line 143)
- Modify: `src/web/markdown-blocks.ts` (fence branch in `scan`)
- Test: `src/web/markdown-blocks.test.ts`

**Interfaces:**

- Produces: `TextBlock` code variant
  `{ readonly kind: "code"; readonly text: string; readonly lang?: string }`.

- [ ] **Step 1: Write the failing tests.** Replace the test
      `fenced code keeps raw text` so that it expects
      `{ kind: "code", text: "flowchart LR\n  a --> b", lang: "mermaid" }` and
      `{ kind: "code", text: "<script>x()</script>\n  **raw**" }` (no `lang`
      key). Add `fence language is the first info word in lowercase`:

  ````ts
  assert.deepEqual(
    markdownBlocks(
      '```Mermaid title="x"\na\n```\n\n~~~mermaid\nb\n~~~\n\n```mermaidx\nc\n```',
    ),
    [
      { kind: "code", text: "a", lang: "mermaid" },
      { kind: "code", text: "b", lang: "mermaid" },
      { kind: "code", text: "c", lang: "mermaidx" },
    ],
  );
  ````

  Add `an indented fence in a list keeps its language`: input
  `"- item\n\n  ```mermaid\n  a\n  ```"` gives a list block, then
  `{ kind: "code", text: "a", lang: "mermaid" }`.

- [ ] **Step 2: Run** `node --test src/web/markdown-blocks.test.ts`. Expected:
      the new tests FAIL (no `lang`).
- [ ] **Step 3: Implement.** Add `lang?` to the type. In the fence branch, take
      `f[3].trim().split(/\s+/)[0]?.toLowerCase()`. Set `lang` only when it is
      not empty.
- [ ] **Step 4: Run** `node --test src/web/markdown-blocks.test.ts` and
      `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(web): keep the fence language on Markdown code blocks`.

### Task 2: Vendor Mermaid with an upgrade script and workflow

**Files:**

- Create: `scripts/mermaid-upgrade-lib.mjs`
- Create: `scripts/mermaid-upgrade-lib.test.mjs`
- Create: `scripts/update-mermaid.mjs`
- Create: `.github/workflows/mermaid-upgrade.yml`
- Create (by the script): `vendor/mermaid/mermaid.min.js`,
  `vendor/mermaid/LICENSE`, `vendor/mermaid/source.json`,
  `vendor/mermaid/DEPENDENCY-LICENSES.md`
- Modify: `THIRD_PARTY_NOTICES.md` (new `## Mermaid` section)
- Modify: `nix/package.nix` (`postInstall`: copy `vendor`)

**Interfaces:**

- Produces in `scripts/mermaid-upgrade-lib.mjs`:
  - `readVendoredMermaidVersion(sourceJson: {version: string}): string`
  - `compareMermaidVersions(a: string, b: string): number`
  - `resolveMermaidUpgrade({ currentVersion: string | null, latestVersion, requestedVersion?, mode: "scheduled"|"manual", validateOnly: boolean }): { targetVersion: string, noUpdate: boolean, validateOnly: boolean }`
  - `renderMermaidPullRequestBody(summary: { currentVersion, targetVersion, releaseNotesUrl, validationCommands: string[] }): string`
  - `updateNoticesVersion(notices: string, version: string): string`
- Produces `vendor/mermaid/source.json`:
  `{ "version", "tarball", "integrity", "sha256" }`. Task 3 reads
  `vendor/mermaid/mermaid.min.js`.

- [ ] **Step 1: Write the failing lib tests** in
      `scripts/mermaid-upgrade-lib.test.mjs`:
  - `compareMermaidVersions` orders `12.4.1 < 12.10.0 < 13.0.0`.
  - `resolveMermaidUpgrade` in scheduled mode with current `12.4.1` and latest
    `12.4.1` gives `noUpdate: true`. With latest `12.5.0` it gives
    `targetVersion: "12.5.0", noUpdate: false`.
  - Scheduled mode with `requestedVersion` throws
    `--mermaid-version requires --mode manual`.
  - Manual mode rejects a prerelease such as `13.0.0-rc.1` with the message
    `Mermaid version must be a stable release: 13.0.0-rc.1`.
  - Manual mode with an older explicit version gives `noUpdate: false` (an
    explicit downgrade is allowed).
  - `renderMermaidPullRequestBody` contains `12.4.1`, `12.5.0`, the release
    notes URL, and each validation command.
  - `updateNoticesVersion` replaces the version on the Mermaid `Source:` line
    (``- Source: `mermaid@12.4.1` from the npm registry``) and throws when that
    line is missing.
- [ ] **Step 2: Run** `node --test scripts/mermaid-upgrade-lib.test.mjs`.
      Expected: FAIL (module missing).
- [ ] **Step 3: Implement the lib.** Follow the shape of
      `scripts/pi-subagents-upgrade-lib.mjs`. Release notes URL:
      `https://github.com/mermaid-js/mermaid/releases/tag/mermaid%40<version>`.
- [ ] **Step 4: Run** the lib tests. Expected: PASS.
- [ ] **Step 5: Implement `scripts/update-mermaid.mjs`.** Flags as in
      `scripts/update-pi-subagents.mjs`: `--mode`, `--mermaid-version`,
      `--summary-json`, `--validate-only`. It:
  1. reads the current version from `vendor/mermaid/source.json` (a missing file
     means no current version, so any target is an update) and the latest stable
     version with `npm view mermaid@latest version`;
  2. stops with `noUpdate` when the lib says so;
  3. runs `npm install --ignore-scripts --no-audit --no-fund mermaid@<v>` in a
     temporary directory;
  4. checks that `npm view mermaid@<v> dist.integrity` equals the `integrity` of
     `node_modules/mermaid` in the temporary `package-lock.json`, and stops with
     an error when they differ;
  5. stops with an error when `dist/mermaid.min.js` contains `<script` in any
     letter case (see the spec's inline-script safety rule), then copies it and
     `LICENSE` to `vendor/mermaid/`;
  6. writes `source.json` with the SHA-256 of the copied bundle;
  7. writes `DEPENDENCY-LICENSES.md` as a table of name, version, and license
     for each package under the temporary `node_modules` except `mermaid`,
     sorted by name;
  8. updates `THIRD_PARTY_NOTICES.md` with `updateNoticesVersion`;
  9. writes the summary JSON (`currentVersion`, `targetVersion`, `noUpdate`,
     `validateOnly`, `releaseNotesUrl`, `validationCommands`).
- [ ] **Step 6: Add the notices section.** In `THIRD_PARTY_NOTICES.md`, add a
      `## Mermaid` section in the style of the `## Site HTTP cache policy`
      section. It has these lines:

  ```markdown
  - Source: `mermaid@12.4.1` from the npm registry
  - Repository: <https://github.com/mermaid-js/mermaid>
  - License: MIT (`vendor/mermaid/LICENSE`)
  - Bundled dependency licenses: `vendor/mermaid/DEPENDENCY-LICENSES.md`
  - Purpose: Diagram rendering in the `patchmill serve` document viewer.
  ```

- [ ] **Step 7: Vendor the bundle.** Run
      `node scripts/update-mermaid.mjs --mode manual --mermaid-version 12.4.1 --summary-json .tmp/mermaid.json`.
      Expected: the four `vendor/mermaid/` files exist, `source.json` has
      `"version": "12.4.1"`, and
      `git diff --stat package.json package-lock.json npm-shrinkwrap.json` is
      empty.
- [ ] **Step 8: Package `vendor` in Nix.** In `nix/package.nix` `postInstall`,
      add `cp -R "$package_dir/vendor" "$out/share/${pname}/vendor"` after the
      `web` copy.
- [ ] **Step 9: Add the workflow.** Copy the structure of
      `.github/workflows/pi-subagents-upgrade.yml`: daily cron `17 7 * * *`,
      `workflow_dispatch` inputs `mermaid-version` and `validate-only`,
      concurrency group `mermaid-upgrade`. Validation steps, when
      `should_validate`: `npm test`, `npm run lint`, Chromium setup as in
      `.github/workflows/ci.yml` then `npm run test:web`,
      `node scripts/smoke-packed-artifact.mjs`,
      `nix build .#patchmill --print-build-logs`, and
      `node scripts/smoke-serve.mjs -- ./result/bin/patchmill`. Omit the
      pi-subagents contract, Bun, and npm hash steps. Pull request: branch
      prefix `automation/mermaid-`, default `automation/mermaid-upgrade`, title
      and commit message `chore(deps): update Mermaid to <version>`, labels
      `dependencies, automated-pr`, `add-paths` `vendor/mermaid/**` and
      `THIRD_PARTY_NOTICES.md`.
- [ ] **Step 10: Verify.** Run
      `node --test scripts/mermaid-upgrade-lib.test.mjs`, `npm run lint`. Run
      the script a second time with
      `--mode scheduled --summary-json .tmp/mermaid.json`. Expected: summary
      shows `"noUpdate": true` when 12.4.1 is the latest, or a planned target
      otherwise. If it changed files, restore them by running Step 7 again with
      `--mermaid-version 12.4.1`, because the vendor files are not committed
      yet.
- [ ] **Step 11: Commit**
      `build(web): vendor Mermaid 12.4.1 with an upgrade workflow`.

### Task 3: Serve the renderer frame

**Files:**

- Create: `web/mermaid-frame.js` (driver, classic script, no `import`)
- Create: `src/web/mermaid-frame.ts`
- Create: `src/web/mermaid-frame.test.ts`
- Modify: `src/web/response-headers.ts` (`setMermaidFrameHeaders`, app
  `img-src`)
- Modify: `src/web/response-headers.test.ts`
- Modify: `src/web/request.ts` (call the route before `readWebAsset`)
- Modify: `eslint.config.js` (add `web/mermaid-frame.js` to the
  `sourceType: "script"` entry of `web/theme-init.js`)
- Modify: `src/web/server-security.test.ts`

**Interfaces:**

- Consumes: `vendor/mermaid/mermaid.min.js` (Task 2).
- Produces:
  - `serveMermaidFrame(input: { path: string; method: string; headers: IncomingHttpHeaders; res: ServerResponse; root: string }): Promise<boolean>`
    in `src/web/mermaid-frame.ts`.
  - `setResponseHeaders(res, profile: "app" | "sample" | "document", ...)`
    stays, plus
    `setMermaidFrameHeaders(res: ServerResponse, scriptHashes: readonly string[]): void`
    in `src/web/response-headers.ts`.
  - Frame messages, used by Task 4: in
    `{ type: "render", id: string, source: string }`; out `{ type: "ready" }`,
    `{ type: "rendered", id: string, svg: string, title: string }`,
    `{ type: "failed", id: string, message: string }`.

- [ ] **Step 1: Write the failing route tests** in
      `src/web/mermaid-frame.test.ts`. Use a fixture root in a temp directory
      with `vendor/mermaid/mermaid.min.js` = `window.mermaid={};` and the real
      `web/mermaid-frame.js` copied in.
  - `serves the frame page with both scripts inline`: status 200, `Content-Type`
    `text/html; charset=utf-8`, body contains the fixture bundle text and has no
    `src=` attribute on any `<script>`.
  - `the CSP allows exactly the inline script hashes`: parse `script-src` from
    the header, compute `sha256-` base64 of each inline `<script>` body, and
    assert the two sets are equal. Assert the header also contains
    `sandbox allow-scripts`, `connect-src 'none'`, and
    `style-src 'unsafe-inline'`.
  - `revalidates with the ETag`: `Cache-Control` is `private, no-cache`; a
    second request with `If-None-Match` gets 304 and an empty body.
  - `HEAD has headers and no body`.
  - `answers 404 when the bundle is missing`.
  - `ignores other paths`: returns `false` for `/mermaid-frame/x` and `/app.js`.
  - `inline scripts survive script-closing text and CRLF`: a stand-in bundle
    `window.a="</SCRIPT>";\r\nwindow.mermaid={};` gives a page whose inline
    script bodies still match the CSP hashes, and the body has no `</SCRIPT>`
    before the final closing tag.
  - `refuses a bundle that contains a script tag`: a stand-in bundle with
    `"<Script>"` gives 404.
- [ ] **Step 2: Add the auth test** to `src/web/server-security.test.ts`:
      `/mermaid-frame` without the cookie gets 401. With the cookie the status
      is not 401. (The test fixture's web root is a bare temp directory with no
      vendored bundle, so the route answers 404 there. The route tests cover the
      200 case.)
- [ ] **Step 3: Update `src/web/response-headers.test.ts`** so that the app
      profile expects `img-src 'self' blob:` and the sample profile still
      expects `img-src 'self'`.
- [ ] **Step 4: Run**
      `node --test src/web/mermaid-frame.test.ts src/web/response-headers.test.ts src/web/server-security.test.ts`.
      Expected: FAIL.
- [ ] **Step 5: Implement the driver** `web/mermaid-frame.js` as in the spec
      section "Frame driver": an IIFE, Mermaid read as
      `/** @type {any} */ (globalThis).mermaid` (so `checkJs` passes),
      `suppressErrorRendering: true`. Parse Mermaid's SVG markup, set `width`
      and `height` from its `viewBox`, and serialize with `XMLSerializer`.
      Truncate `message` to 200 characters. Post replies with target origin
      `"*"`, because the parent origin is not visible from an opaque origin.
- [ ] **Step 6: Implement `src/web/mermaid-frame.ts`.** Build the page once per
      root and keep it in a `Map`. The page has a `<!doctype html>`, a
      `<meta charset="utf-8">`, and the two inline scripts in order: bundle,
      then driver. Apply the spec's inline-script safety rule before hashing:
      normalize line endings to LF, escape `</script` case-insensitively, and
      refuse (404) a body with `<script` in any letter case. The ETag is `"` +
      the SHA-256 hex of the page + `"`. Read errors with code `ENOENT` give
      404; other errors rethrow.
- [ ] **Step 7: Implement the headers.** `setMermaidFrameHeaders` writes the
      spec's CSP with the given hashes, `Cache-Control: private, no-cache`,
      `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`. In
      `policy("app")` add `blob:` to `img-src`.
- [ ] **Step 8: Wire the route.** In `src/web/request.ts`, after the
      `GET`/`HEAD` method check and before `apiResponse`, call
      `serveMermaidFrame` with `root: dirname(webRoot)`. `resolveWebRoot`
      returns `<package root>/web`, so this is the package root. Return when it
      answers `true`.
- [ ] **Step 9: Run** the tests from Step 4 and `npm run check:types`. Expected:
      PASS.
- [ ] **Step 10: Commit** `feat(web): serve a sandboxed Mermaid renderer frame`.

### Task 4: Diagram renderer protocol in the browser

**Files:**

- Create: `web/mermaid.js` (`createMermaidRenderer`, `mermaidFramePort`)
- Create: `src/web/browser-mermaid.test.ts`
- Modify: `src/web/assets.ts` (add `mermaid.js` to `publicFiles`; without it
  `web/artifacts.js` fails to import and the app does not load)
- Modify: `scripts/smoke-serve.mjs` (add `/mermaid.js` to the asset loop)

**Interfaces:**

- Consumes: frame messages from Task 3.
- Produces:
  - `createMermaidRenderer(port, options?: { timeoutMs?: number }): { render(source: string): Promise<{ svg: string, title: string } | { error: string }>, dispose(): void }`
  - `mermaidFramePort(doc: Document): { post(message: object): void, listen(handler: (message: unknown) => void): () => void }`

- [ ] **Step 1: Write the failing tests** in `src/web/browser-mermaid.test.ts`
      with an in-memory port that records posts and lets the test push replies.
      Use `mock.timers` from `node:test` for timeouts.
  - `listens at creation and waits for ready`: creating the renderer calls
    `port.listen` once. `render("a")` posts nothing; after `{type:"ready"}` it
    posts `{ type: "render", id, source: "a" }`.
  - `one request in flight`: `render("a")` and `render("b")` after `ready` give
    one post. The reply for `a` triggers the post for `b`.
  - `resolves a rendered reply`: reply with matching `id`, `svg: "<svg></svg>"`,
    `title: "T"` resolves to `{ svg: "<svg></svg>", title: "T" }`.
  - `resolves a failed reply as an error`: resolves to
    `{ error: "Parse error" }`.
  - `ignores replies that do not match`: unknown `id`, missing `svg`, and
    `svg: "<script>"` leave the promise pending. A later valid reply resolves
    it.
  - `same source twice posts once`: two `render("a")` calls give one post and
    both resolve to the same result. A third call after resolution resolves from
    the cache with no post.
  - `request timeout`: no reply in 10 000 ms resolves that render to
    `{ error: "The diagram did not render in time." }`. A queued render and a
    later render resolve to
    `{ error: "The diagram renderer stopped responding." }` with no new post.
  - `each timeout covers one render`: with three queued renders that each get a
    reply after 6 000 ms, all three resolve to results (no timeout).
  - `start timeout`: no `ready` in 10 000 ms resolves all pending and later
    renders to `{ error: "The diagram renderer did not start." }`.
  - `cache keeps at most 50 entries`: after 51 distinct sources, the first
    source posts again.
  - `dispose stops listening`: after `dispose()`, replies are ignored and
    pending renders resolve to
    `{ error: "The diagram renderer did not start." }`.
- [ ] **Step 2: Run** `node --test src/web/browser-mermaid.test.ts`. Expected:
      FAIL.
- [ ] **Step 3: Implement `createMermaidRenderer`.** IDs come from a counter.
      Failed results are not cached, so a later re-render tries again.
- [ ] **Step 4: Implement `mermaidFramePort(doc)`.** It creates the iframe on
      the first `listen` call with class `md-mermaid-renderer`,
      `sandbox="allow-scripts"`, `src="/mermaid-frame"`, `aria-hidden="true"`,
      `tabindex="-1"`, and `title="Diagram renderer"`, appended to `doc.body`.
      It queues posts until the frame `load` event. Its listener on `window`
      accepts a `message` event only when
      `event.source === frame.contentWindow`.
- [ ] **Step 5: Add `mermaid.js` to `publicFiles`** in `src/web/assets.ts` and
      `/mermaid.js` to the asset loop in `scripts/smoke-serve.mjs`.
- [ ] **Step 6: Run** the tests, `node --test src/web/server-resources.test.ts`,
      and `npm run check:types`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(web): add the Mermaid renderer protocol`.

### Task 5: Show diagrams in the document viewer

**Files:**

- Modify: `web/dom.js` (`renderBlocks(doc, blocks, options?)`)
- Modify: `web/mermaid.js` (add `hydrateMermaid`)
- Modify: `web/artifacts.js` (document preview, close and re-render cleanup)
- Modify: `web/styles/artifacts.css` (`.md-body pre`, `.md-mermaid*`,
  `.md-mermaid-renderer`)
- Modify: `src/web/samples/documents.ts` (one Mermaid block in a sample spec)
- Create: `scripts/check-mermaid-diagrams.mjs`
- Modify: `package.json` (`test:web` adds the new check)

**Interfaces:**

- Consumes: `createMermaidRenderer`, `mermaidFramePort` (Task 4); `lang` on code
  blocks (Task 1).
- Produces:
  - `renderBlocks(doc, blocks, options?: { mermaid?: boolean })`
  - `hydrateMermaid(root: ParentNode, renderer): { release(): void }`. `release`
    revokes every `blob:` URL that this call created and makes later results
    change nothing.

- [ ] **Step 1: Write the browser check** `scripts/check-mermaid-diagrams.mjs`,
      based on `scripts/check-document-sandbox.mjs`. Serve sample data with a
      spec artifact whose Markdown has, in order: a paragraph, a valid
      `flowchart LR` block with a label that contains a non-breaking space
      (U+00A0), the same block again, a valid `stateDiagram-v2` block, a wide
      `sequenceDiagram` with eight participants, an invalid block
      (`stateDiagram-v2\n  Idle -> Running`), a hostile block
      (`%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n  A["<img src=x onerror=window.pwned=1>"] --> B\n  click A call alert()`),
      a `json` fence, and a final paragraph `End of document.` Open the viewer
      at 1280×900 and 390×844, wait for no figure with `data-state="pending"`,
      then assert:
  - the two flowchart blocks, the state diagram, and the sequence diagram have
    `data-state="rendered"` and an `<img>` with a `blob:` `src` and
    `naturalWidth > 0`; the two flowchart images have different `src` values;
  - the wide diagram's `.md-mermaid-scroll` has `scrollWidth > clientWidth`;
    `.vw-body` has `scrollWidth <= clientWidth`; and
    `document.scrollingElement.scrollWidth <= innerWidth`;
  - the invalid block has `data-state="failed"`, a note that starts with
    `This diagram could not be rendered:`, and a visible `<pre>` with the
    source;
  - `window.pwned` is undefined in the app page and no dialog opened;
  - the `json` fence is a plain `<pre>`, and `End of document.` is present;
  - clicking `Show source` shows the `<pre>`, sets `aria-expanded="true"`, and
    changes the label to `Hide source`;
  - no `securitypolicyviolation` event fired in the app page, and the DevTools
    network log has no request to a host other than the serve host;
  - closing the viewer while a render is pending, in a freshly loaded page so
    the renderer cache is empty: wrap `URL.createObjectURL` to count calls
    before the page script runs, open the spec, and close it at once. Then
    reopen and wait until every valid figure is rendered, which proves the first
    replies arrived. Assert that no `createObjectURL` call happened between
    close and reopen.
- [ ] **Step 2: Run**
      `CHROMIUM=$(command -v chromium) node scripts/check-mermaid-diagrams.mjs`.
      Expected: FAIL (no figures).
- [ ] **Step 3: Implement the `renderBlocks` option** in `web/dom.js`. With
      `mermaid: true`, a code block with `lang === "mermaid"` becomes the
      pending figure from the spec section "Viewer rendering". All other blocks
      are unchanged.
- [ ] **Step 4: Implement `hydrateMermaid`.** For each
      `figure.md-mermaid[data-state="pending"]`, call `renderer.render` with the
      `<pre>` text. When the result arrives, and again after `img.decode()`
      settles, return early if the handle is released. Then apply the success or
      failure DOM from the spec section "Viewer rendering". The image `width`
      and `height` come from the SVG root attributes. Show the image only after
      `img.decode()` resolves; on rejection revoke the URL and apply the failure
      DOM with the message `The diagram image could not be shown`.
- [ ] **Step 5: Wire the viewer.** In `web/artifacts.js`, create one renderer
      for the page on first use with
      `createMermaidRenderer(mermaidFramePort(doc))`. Pass `{ mermaid: true }`
      for document previews and call `hydrateMermaid` when the article has a
      pending figure. Keep the returned handle. Call `release()` before each
      `render()` replaces the body and on dialog `close`.
- [ ] **Step 6: Add the styles** from the spec section "Styles" and the mockup:
      `.md-body pre`, `.md-mermaid`, `.md-mermaid-scroll` (white,
      `overflow-x: auto`), `.md-mermaid-scroll img { max-width: none }`, the
      toggle bar, `.md-mermaid-error`, and `.md-mermaid-renderer`
      (`position: fixed`, `inset: 0 auto auto 0`, `width: 1200px`,
      `height: 800px`, `opacity: 0`, `pointer-events: none`, `z-index: -1`,
      `border: 0`). Do not move it off-screen or use `visibility: hidden`:
      Chromium throttles such cross-origin frames.
- [ ] **Step 7: Add the sample.** Add a short `flowchart LR` Mermaid block to
      one sample spec in `src/web/samples/documents.ts`, with `lang: "mermaid"`.
- [ ] **Step 8: Add the check to `test:web`** in `package.json`.
- [ ] **Step 9: Run** the browser check, `npm run test:web`, `npm test`, and
      `npm run lint`. Expected: PASS.
- [ ] **Step 10: Look at the result.** Run `patchmill serve --sample`, open the
      sample spec in both themes at desktop and mobile widths, and compare it
      with the mockup.
- [ ] **Step 11: Commit**
      `feat(web): render Mermaid diagrams in the document viewer`.

### Task 6: Package and final verification

**Files:**

- Modify: `scripts/smoke-serve.mjs` (assert `/mermaid-frame` returns 200 with
  the cookie)
- Modify: `.github/workflows/ci.yml` (`nix` job: run the serve smoke test on the
  Nix result)

- [ ] **Step 1: Add the smoke assertion.** In `scripts/smoke-serve.mjs`, after
      the existing asset checks, request `/mermaid-frame` with the cookie.
      Expect status 200 and a body length over 1 000 000 bytes.
- [ ] **Step 2: Run** `node scripts/smoke-packed-artifact.mjs`. Expected: PASS,
      which proves that the npm package ships `vendor/mermaid`.
- [ ] **Step 3: Guard the Nix package in CI.** In the `nix` job of
      `.github/workflows/ci.yml`, after `Smoke test Nix package`, add a step
      that runs `node scripts/smoke-serve.mjs -- ./result/bin/patchmill`. Add
      `actions/setup-node@v4` with `node-version: 24` before it if the job has
      no Node. The Nix `checkPhase` runs in the build tree and cannot detect a
      missing `vendor` copy in `postInstall`.
- [ ] **Step 4: Run** `nix build .#patchmill --print-build-logs`, then
      `node scripts/smoke-serve.mjs -- ./result/bin/patchmill`. Expected: the
      build succeeds with an unchanged `npmDepsHash`, and the smoke test passes,
      including `/mermaid-frame`.
- [ ] **Step 5: Run** `npm test`, `npm run lint`, and `npm run test:web`.
      Expected: PASS.
- [ ] **Step 6: Commit** `test(web): check the packaged Mermaid renderer frame`.

## Verification choices

- Unit tests cover behavior with a regression cost: fence parsing (Task 1),
  version selection and notices update (Task 2), route, CSP hashes, and caching
  (Task 3), and the renderer protocol (Task 4).
- The real-browser check covers DOM, layout, CSP, and isolation behavior that
  `node:test` cannot exercise (Task 5).
- No tests for the workflow YAML, the vendored files, or the notices text. Lint,
  a script run (Task 2 Step 7 and Step 10), and the Nix build verify them. After
  merge, a manual `validate-only` dispatch of the workflow confirms it.

## Visual explanation

Task order follows the data path. Task 1 and Task 2 are independent. Task 3
needs the vendored bundle from Task 2, and Task 4 needs the frame messages from
Task 3. Task 5 joins the parser change and the renderer in the viewer.

```mermaid
flowchart LR
    T1["1. Fence language"] --> T5["5. Viewer diagrams"]
    T2["2. Vendor Mermaid and upgrade workflow"] --> T3["3. Renderer frame route"]
    T3 --> T4["4. Renderer protocol"]
    T4 --> T5
    T5 --> T6["6. Package and verify"]
```

## Planning review

### Entry 1: combined spec and plan review

- Scope: combined pass of the spec and the plan (no planning gate; boundary at
  the start of implementation). Other document in scope: the spec
  `docs/specs/2026-12-05-issue-471-render-mermaid-diagrams-in-specs-and-plans-in-th-design.md`.
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision `4ef5be42ac0b36d8a27a8babe3562e7330c0be6f`.
- Reviewed body SHA-256: spec
  `a4e7ce9bdf8e90983f1b36f8ed01ab28dec6bdd5476f965b740dc46ffd2c5ed4`, plan
  `2bfc7e25497417c8e42cc442ef2ef5a939d1186c9add4f746c2a270ff1ce3010`. The plan
  was compared with that spec body.
- Survey: the reviewer inspected `markdown-blocks.ts`, `dom.js`, `artifacts.js`,
  `request.ts`, `auth.ts`, `assets.ts`, `response-headers.ts`, the Nix package,
  the test fixtures, and the cached Mermaid 12.3.0 bundle. It confirmed the
  security architecture, the `vendor/` packaging approach, the workflow shape,
  and the Task 1 tests.
- Findings and dispositions:
  - B1 (blocker): the renderer waited for `ready` before it posted, and the port
    created the frame on the first post. Accepted: the port creates the frame on
    the first `listen`, and the renderer listens at creation.
  - B2 (blocker): `web/mermaid.js` was missing from `publicFiles`. Accepted:
    Task 4 adds it, and the serve smoke test requests it.
  - B3 (blocker): the auth test could not get 200 with the fixture web root.
    Accepted: it asserts 401 without the cookie and not 401 with it.
  - S1: HTML-serialized SVG is not always valid XML. Accepted: the driver
    serializes with `XMLSerializer`, and the viewer falls back when
    `img.decode()` fails.
  - S2: a late result after close. Accepted: a released flag on the
    `hydrateMermaid` handle.
  - S3: `checkJs` and ESLint for the classic script. Accepted: an IIFE,
    `globalThis.mermaid`, and the `sourceType: "script"` entry.
  - S4: inline-script robustness. Accepted: line-ending normalization, an escape
    in any letter case, refusal of `<script`, and tests.
  - S5: the restore step in Task 2. Accepted: run Step 7 again.
  - S6: serial timeouts. Accepted: one request in flight, then fail fast after a
    timeout.
  - S7: "diagram" already names a Show-me Artifact kind. Accepted: the `mermaid`
    prefix for all new names.
  - S8: small inconsistencies. Accepted: `setMermaidFrameHeaders`, the plan
    visual text, and `suppressErrorRendering`.
  - S9: Nix packaging guard. Accepted: the CI `nix` job and the upgrade workflow
    run the serve smoke test on the Nix result.
  - S10: browser check coverage and frame throttling. Accepted: the `.vw-body`
    overflow assertion, a state diagram, and an in-viewport frame with
    `opacity: 0`.
- Inspection limits: no browser, network, Nix build, or full test run. Mermaid
  12.4.1 was not inspected; the evidence comes from 12.3.0.
- Confirmation: a fresh `reviewer` (same model and thinking) confirmed that B1
  to B3 are resolved and S1 to S10 are applied, with no new blocker. Outcome:
  ready. It left four suggestions, and the planner accepted all of them after
  the confirmation:
  - C1: the "off-screen size" bullet became "in-viewport size".
  - C2: the close-while-pending browser check runs in a fresh page with an empty
    cache.
  - C3: the released flag is also checked after `img.decode()`.
  - C4: the cache wording no longer claims no flicker.
  - Also: a missing `source.json` means no current version
    (`currentVersion: string | null`).
- Final body SHA-256: spec
  `15caa4c732d7bf5e3218248abcbb5edf0dd4b65dc21a33289b8e61d161bae057`, plan
  `5743d4fc74ee23333cb23b3a8cbdf85d6780bb0263f49b820ca8c574e73f2b91`. The plan
  was compared with spec body
  `15caa4c732d7bf5e3218248abcbb5edf0dd4b65dc21a33289b8e61d161bae057`.
- Outcome: ready.
