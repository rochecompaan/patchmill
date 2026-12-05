# Render Mermaid diagrams in the serve document viewer

Issue: [#471](https://github.com/rochecompaan/patchmill/issues/471)

## Intent

Specs and plans often contain fenced `mermaid` blocks. The `patchmill serve`
document viewer shows these blocks as raw Mermaid source in a plain code block.
A flowchart is hard to read as text, and long lines overflow the panel.

The viewer must show each Mermaid block as a diagram. Spec and plan content
comes from branches, so the diagram source is untrusted. Rendering must not give
that content access to the app page, its cookie, or its API.

## Agreed scope

These decisions come from the issue and the planning conversation with the
maintainer:

- Mermaid blocks render as diagrams in the spec and plan viewer only. Mermaid
  blocks in agent thread messages stay plain code blocks.
- Mermaid runs in an isolated, sandboxed frame. The app page never runs Mermaid.
- One hidden renderer frame serves all diagrams. The viewer shows each result as
  an image (`<img>` with a `blob:` URL of the SVG). The maintainer accepted this
  change from "one frame per diagram" after the auth and size findings in
  [Current behavior](#current-behavior).
- Patchmill vendors the single-file Mermaid browser bundle. It is not an npm
  dependency.
- A scheduled CI workflow upgrades the vendored bundle and opens a pull request,
  like the other dependency upgrade workflows.

## Current behavior

- `src/web/markdown-blocks.ts` parses a fence into `{ kind: "code", text }` and
  discards the info string. The test `fenced code keeps raw text` in
  `src/web/markdown-blocks.test.ts` confirms that a `mermaid` fence becomes a
  plain code block.
- `src/web/issue-documents.ts` calls `markdownBlocks` for spec and plan
  documents. The `Artifact` preview `{ kind: "document", blocks }` carries the
  blocks to the browser.
- `web/artifacts.js` (`mountArtifactViewer`) renders a document preview with
  `renderBlocks` from `web/dom.js`. The thread view (`web/thread.js`) uses the
  same `renderBlocks` for message blocks.
- `src/web/response-headers.ts` sets the app CSP: `script-src 'self'`,
  `style-src 'self'`, `img-src 'self'`, `frame-src 'self'`. Mermaid writes a
  `<style>` element and `style` attributes into its SVG. The app CSP blocks
  both, so in-page rendering would produce unstyled diagrams.
- Every request needs the `patchmill_serve` cookie, which is `SameSite=Strict`
  (`src/web/auth.ts`). A frame that is sandboxed without `allow-same-origin` has
  an opaque origin. The browser treats subresource requests from that frame as
  cross-site and does not send the cookie. A `<script src>` in such a frame gets
  a 401 response. So the frame HTML must contain its scripts inline.
- The Mermaid browser bundle `mermaid.min.js` (version 12.4.1) is 5.7 MB. One
  frame for each diagram would parse and hold one Mermaid instance per diagram.
- The npm package `mermaid` has 22 runtime dependencies, about 130 MB in total.
  Only the browser uses Mermaid, so these Node packages give no value to
  Patchmill users.
- `vendor/` already holds vendored code (`vendor/http-cache-semantics`). The npm
  `files` list includes `vendor`. `nix/package.nix` copies `web`, `src`, and
  other directories into `share/patchmill`, but not `vendor`.

## Goals

- A fenced block with the info string `mermaid` shows as a rendered diagram in
  the spec and plan viewer.
- All other code blocks render as before.
- Invalid Mermaid source shows the raw source as a code block and a short error
  note. The rest of the document renders normally.
- Wide diagrams scroll horizontally inside the panel. The document column does
  not overflow.
- `patchmill serve` serves Mermaid from the installed package. No CDN, no
  network.
- The viewer loads Mermaid only when an open document contains a Mermaid block.
- A CI workflow keeps the vendored bundle current.

## Non-goals

- Diagrams in agent thread messages, issue bodies, or the Pi thread.
- Syntax highlighting for other code blocks.
- Other diagram languages (PlantUML, Graphviz).
- Server-side rendering of diagrams.
- Click actions, links, or interactive features inside diagrams.

## Anti-goals

- Any change that lets branch content run script with the app origin, read the
  serve cookie, or call the serve API.
- Relaxing `script-src` or `style-src` in the app CSP.
- An auth exemption for any route.
- Network access to load Mermaid or fonts.

## Design

### Overview

```mermaid
sequenceDiagram
    participant V as Document viewer (app origin)
    participant R as Renderer frame (opaque origin)
    participant S as patchmill serve
    V->>S: GET /mermaid-frame (cookie)
    S-->>V: HTML with inline Mermaid bundle and driver
    R-->>V: ready
    V->>R: render {id, source}
    alt valid source
        R-->>V: rendered {id, svg, title}
        V->>V: show img with blob: URL
    else invalid source or timeout
        R-->>V: failed {id, message}
        V->>V: keep code block and show error note
    end
```

### Fence language in Markdown blocks

`markdownBlocks` keeps the fence language on code blocks.

- `TextBlock` code variant in `src/web/api-types.ts` becomes
  `{ kind: "code"; text: string; lang?: string }`.
- `lang` is the first word of the fence info string, in lowercase. The parser
  omits `lang` when the info string is empty. For example, ` ```Mermaid title `
  gives `lang: "mermaid"`.
- The field is optional so that other producers of code blocks (samples, web
  session, Pi thread) stay valid without change.
- Inline code spans do not get `lang`.

### Vendored bundle

`vendor/mermaid/` holds:

- `mermaid.min.js`: the `dist/mermaid.min.js` file from the npm tarball,
  unchanged.
- `LICENSE`: the Mermaid MIT license from the tarball.
- `source.json`: `version`, `tarball` URL, the tarball `integrity` from the npm
  registry, and the SHA-256 of `mermaid.min.js`.
- `DEPENDENCY-LICENSES.md`: the name, version, and license of each package that
  npm installs with that Mermaid version. The upgrade script writes this file.

`THIRD_PARTY_NOTICES.md` gets a Mermaid section that names the version, the
license, and these two files.

Packaging:

- npm: `vendor` is already in `files`.
- Nix: `nix/package.nix` `postInstall` copies `vendor` into
  `share/patchmill/vendor`. `npmDepsHash` does not change, because the npm
  dependency tree does not change. The Nix `checkPhase` runs in the build tree,
  which has `vendor`, so it cannot catch a missing copy. The `nix` job in
  `.github/workflows/ci.yml` therefore runs `scripts/smoke-serve.mjs` against
  `./result/bin/patchmill`, and the smoke test requests `/mermaid-frame`.
- `prettier` already ignores `vendor/`. ESLint globs do not include `vendor/`.

### Renderer frame route

A new module `src/web/mermaid-frame.ts` owns the frame page.

- Route: `GET` or `HEAD` `/mermaid-frame`. The route runs after the normal host,
  origin, and cookie checks in `src/web/request.ts`, like every other route.
- Body: one HTML page. It contains two inline classic scripts: the vendored
  `mermaid.min.js`, then the driver from `web/mermaid-frame.js`. No external
  scripts, styles, or fonts.
- The module builds the page once per process from the files under the package
  root (`dirname(webRoot)`). It computes the SHA-256 hash of each inline script
  and an ETag from the page bytes.
- Inline-script safety: before hashing, the module normalizes CRLF and CR to LF
  and escapes every `</script`, in any letter case, as `<\/script`. If a script
  body contains `<script` in any letter case, the module refuses to build the
  page and the route answers `404`. The upgrade script makes the same check, so
  an unsafe bundle fails in CI before it reaches a pull request.
- Headers: `setMermaidFrameHeaders(res, scriptHashes)` in
  `src/web/response-headers.ts` writes this CSP:

  ```text
  default-src 'none'; script-src 'sha256-<bundle>' 'sha256-<driver>';
  style-src 'unsafe-inline'; img-src data:; font-src data:;
  connect-src 'none'; worker-src 'none'; frame-src 'none';
  object-src 'none'; base-uri 'none'; form-action 'none';
  frame-ancestors 'self'; sandbox allow-scripts
  ```

  The hashes vary, so the function takes them as input. It is separate from
  `setResponseHeaders`, whose profiles have fixed policies.

- Caching: `Cache-Control: private, no-cache` and the ETag. A matching
  `If-None-Match` gets `304`. The browser then reuses its copy of the 5.7 MB
  page. All other routes keep `no-store`.
- If the bundle file is missing, the route answers `404`. The viewer then shows
  every Mermaid block as code with the error note.

The module interface:

```ts
/** Serves /mermaid-frame. Returns false for other paths. */
export function serveMermaidFrame(input: {
  path: string;
  method: string;
  headers: IncomingHttpHeaders;
  res: ServerResponse;
  root: string; // package root; tests pass a fixture root
}): Promise<boolean>;
```

Callers do not know about hashes, ETags, or the CSP string. Tests use a fixture
root with a small stand-in bundle.

### Frame driver

`web/mermaid-frame.js` is a classic script that runs in the frame.

- At start it calls `mermaid.initialize` with:
  - `startOnLoad: false`
  - `securityLevel: "strict"`
  - `theme: "neutral"`
  - `htmlLabels: false`, so labels are SVG text and render inside an `<img>`
  - `suppressErrorRendering: true`, so a parse error throws without drawing an
    error diagram, and Mermaid removes its temporary element
  - `flowchart.useMaxWidth: false` and the same for other diagram types, so the
    SVG has a fixed intrinsic size
- Mermaid does not let `%%{init}%%` directives change `securityLevel`. The
  driver does not depend on directive behavior for safety: the sandbox and the
  `<img>` display are the security boundary.
- It posts `{ type: "ready" }` to `parent`.
- It accepts `{ type: "render", id, source }` only when `event.source` is
  `parent`. It renders one request at a time, in arrival order.
- On success it posts `{ type: "rendered", id, svg, title }`. Mermaid returns
  HTML-serialized markup, which is not always valid XML (for example `&nbsp;`).
  An `<img>` parses an SVG blob as XML. So the driver parses the markup into the
  frame document, sets explicit `width` and `height` attributes from the
  `viewBox`, and serializes the SVG element again with `XMLSerializer`. That
  string is `svg`. `title` is the text of the SVG `<title>` (from `accTitle`),
  or an empty string.
- On failure it posts `{ type: "failed", id, message }`. `message` is the first
  line of the Mermaid error, at most 200 characters.
- It removes any temporary render element after each request.
- The driver is wrapped in an IIFE so that it adds no globals. It reads Mermaid
  as `globalThis.mermaid`.

### Diagram module in the browser

A new module `web/mermaid.js` owns the browser side.

```js
/**
 * @param {{ post(message: object): void,
 *           listen(handler: (message: unknown) => void): () => void }} port
 * @param {{ timeoutMs?: number }} [options]
 */
export function createMermaidRenderer(port, options);
// → { render(source): Promise<{ svg, title } | { error }>, dispose() }

/** Real port: creates the hidden renderer frame in `doc` on first listen. */
export function mermaidFramePort(doc);

/** Replaces pending diagram figures under `root` with results. */
export function hydrateMermaid(root, renderer);
// → { release() }
```

`src/web/assets.ts` adds `mermaid.js` to `publicFiles`, because
`web/artifacts.js` imports it and the app does not load without it.
`web/mermaid-frame.js` is not a public file: only the frame route reads it.

- `createMermaidRenderer` holds the request IDs, the queue, the timeouts, and a
  cache of successful results by source (at most 50 entries).
- It calls `port.listen` once, when it is created, and posts nothing until the
  port delivers `ready`. It keeps one request in flight at a time, so each 10 s
  timeout measures one render. A request that times out fails with "The diagram
  did not render in time." Then the frame is probably stuck, so all queued and
  later requests fail with "The diagram renderer stopped responding."
- It validates each reply: the `id` must match a pending request, and `svg` must
  be a string that starts with `<svg`. Any other reply is ignored.
- The port is the seam. `mermaidFramePort` is the production adapter. Unit tests
  use an in-memory port. The protocol rules live in one place and the tests
  exercise them through `render`.
- `mermaidFramePort(doc)` creates the frame on the first `listen` call, not
  before. The renderer is created on first use, so the frame loads only when an
  open document has a Mermaid block. The frame is `sandbox="allow-scripts"`,
  `src="/mermaid-frame"`, `aria-hidden="true"`, `tabindex="-1"`.
- Frame layout: Mermaid measures text with `getBBox`, so the frame needs a real
  layout (not `display: none`). Chromium throttles timers and animation frames
  in cross-origin frames that are off-screen or `visibility: hidden`. So the
  frame sits inside the viewport at a fixed size, with `opacity: 0`,
  `pointer-events: none`, and a `z-index` below the page. The frame stays for
  the life of the page, so Mermaid loads at most once per page. It accepts
  messages only when `event.source` is the frame window.
- If the frame does not post `ready` within the timeout, all pending and later
  requests fail with "The diagram renderer did not start."

### Viewer rendering

- `renderBlocks(doc, blocks, { mermaid: true })` turns a code block with
  `lang === "mermaid"` into a pending figure:

  ```html
  <figure class="md-mermaid" data-state="pending">
    <div class="md-mermaid-scroll"></div>
    <pre>…source…</pre>
  </figure>
  ```

  The source stays visible while the diagram renders. Without the option, all
  code blocks render as `<pre>` as before. `web/thread.js` does not pass the
  option.

- `web/artifacts.js` passes `{ mermaid: true }` for document previews. When the
  article contains a pending figure, it calls `hydrateMermaid` with the page
  renderer. The renderer is created once, on first use.
- On success, `hydrateMermaid`:
  - creates an `<img>` with a `blob:` URL of the SVG (`image/svg+xml`), `alt`
    set to `title` or "Mermaid diagram", and the SVG width and height;
  - puts the image in `.md-mermaid-scroll`, which gets `tabindex="0"` and an
    `aria-label`, so keyboard users can scroll a wide diagram;
  - hides the `<pre>` and adds a "Show source" toggle button below the diagram
    (`aria-expanded`, `aria-controls`). The label changes to "Hide source" when
    the source shows;
  - sets `data-state="rendered"`.
- It shows the image only after `img.decode()` resolves. If decoding fails, it
  revokes the URL and treats the block as failed with the message "The diagram
  image could not be shown".
- On failure, it keeps the `<pre>`, adds a note before it, and sets
  `data-state="failed"`. Note text: "This diagram could not be rendered:
  `message`. The source is shown below.", where `message` is the frame's error
  text.
- `hydrateMermaid` returns a handle with `release()`. The viewer calls it when
  it replaces or closes the document view. `release()` revokes each `blob:` URL
  and sets a released flag. A result that arrives after `release()` changes
  nothing and creates no URL. `hydrateMermaid` checks the flag again after
  `img.decode()` settles. Closing the dialog does not detach the article, so a
  connected-node check alone is not enough.
- Full-screen view (added in pull request review): each rendered diagram has an
  overlay button in the top-right corner of its panel ("Show diagram full
  screen"). It opens a modal dialog above the viewer (`web/mermaid-zoom.js`).
  The dialog shows a copy of the image fitted to the screen, wide or tall, with
  an "Actual size" toggle button (`aria-pressed`) and a close button. Its body
  is a focusable, labelled scroll area, so keyboard users can pan a large
  diagram at actual size. Escape closes only this dialog, and focus returns to
  the overlay button. `release()` closes the dialog when it shows an image from
  the released view.
- If the viewer re-renders the same document (for example after a live update),
  the source cache gives the result with no new frame request. The source can
  show briefly while the image decodes.

### App CSP change

The `app` profile adds `blob:` to `img-src`: `img-src 'self' blob:`. The
`sample` and `document` profiles do not change. An SVG in an `<img>` cannot run
script or load other resources, so its inline styles do not weaken the page.

### Styles

In `web/styles/artifacts.css`:

- `.md-mermaid`: a light panel (`background: #fff`) in both themes, with
  `--line` border and `--r-m` radius, the same as `.art-frame`. The `neutral`
  Mermaid theme reads well on white, so the diagram does not need a re-render
  when the theme changes.
- `.md-mermaid-scroll`: `overflow-x: auto`, so a wide diagram scrolls inside the
  panel. The image keeps its intrinsic width (`max-width: none`).
- `.md-body` uses the full width of the viewer pane, with no `72ch` limit, so
  diagrams get as much room as the pane allows (changed in pull request review).
- `.md-body pre`: a styled code block for all fenced code in documents
  (monospace, `--panel-2` background, `overflow-x: auto`). Today document
  `<pre>` has no rule and long lines overflow.
- The error note uses `--stop-text` on `--stop-soft`, the same tokens as other
  error states.
- `.md-mermaid-renderer`: the hidden frame layout from "Diagram module in the
  browser".

### Upgrade workflow

The workflow follows `.github/workflows/pi-subagents-upgrade.yml`.

- `.github/workflows/mermaid-upgrade.yml`: daily schedule and
  `workflow_dispatch` with inputs `mermaid-version` and `validate-only`.
- `scripts/mermaid-upgrade-lib.mjs`: pure functions. Read the current version
  from `vendor/mermaid/source.json`, select the latest stable version (no
  prerelease) or the explicit version, compare versions, and render the pull
  request body.
- `scripts/update-mermaid.mjs`: the CLI. It installs `mermaid@<version>` with
  `npm install --ignore-scripts` into a temporary directory. It checks the
  tarball integrity against the registry. It refuses a bundle that contains
  `<script` in any letter case. Then it copies `dist/mermaid.min.js` and
  `LICENSE`, writes `source.json` and `DEPENDENCY-LICENSES.md`, and updates the
  version in `THIRD_PARTY_NOTICES.md`. It writes a summary JSON for the
  workflow.
- Validation steps: `npm test`, `npm run lint`, the real-browser diagram check
  with Chromium, the packed artifact smoke test, `nix build .#patchmill`, and
  `scripts/smoke-serve.mjs` against the Nix result.
- The pull request uses the automation bot token, the branch
  `automation/mermaid-upgrade`, and the labels `dependencies` and
  `automated-pr`. `add-paths`: `vendor/mermaid/**` and `THIRD_PARTY_NOTICES.md`.

### Sample data

One sample spec in `src/web/samples/documents.ts` gets a Mermaid flowchart, so
`patchmill serve --sample` shows a diagram.

## Frontend design

Frontend design applies. The change adds a visible diagram panel, a source
toggle, an error note, horizontal scroll, and a code block style in the document
viewer.

The design follows the existing serve design system: tokens from
`web/styles/base.css`, the `.art-frame` panel treatment, and the existing error
colors. Repository policy and the existing design system rank above generic
frontend-design guidance, so this change adds no new palette or type. The one
deliberate choice is the white diagram panel in both themes. It matches the
mockup frame and avoids theme-specific diagram renders.

## Domain and architecture analysis

Domain modeling does not apply. The change adds no domain concept and changes no
term in `GLOSSARY.md`. A Mermaid diagram is a display detail of an existing
`Artifact` preview.

Codebase design applies to the new modules. Each module is deep for its callers:

- `markdownBlocks` keeps its interface. Callers get `lang` with no new call.
- `serveMermaidFrame` hides the page build, script hashes, CSP, and ETag behind
  one call. The real seam is the package root, which tests replace with a
  fixture root.
- `createMermaidRenderer` hides the message protocol, ordering, timeouts,
  validation, and cache behind `render(source)`. The port seam has two real
  adapters: the frame port in production and an in-memory port in tests.
- `hydrateMermaid` owns all DOM changes for diagrams. `renderBlocks` only emits
  a pending figure.

## Security

- The renderer frame has an opaque origin and no network (`connect-src 'none'`).
  It cannot read the cookie, call the API, or reach the parent DOM.
- Only the bundle and driver can run in the frame (CSP hashes).
- Mermaid runs with `securityLevel: "strict"`, which sanitizes labels and
  disables click callbacks.
- The app shows SVG only through `<img>`. An image document runs no script and
  loads no external resources.
- The viewer accepts replies only from the frame window and only for pending
  IDs.
- The frame route needs the same cookie and host checks as every route.

## Approaches

1. **One sandboxed renderer frame, results shown as `<img>` (chosen).** The app
   CSP keeps strict `script-src` and `style-src`. Mermaid loads once per page.
   The cost is one `img-src blob:` addition and diagram text that cannot be
   selected. The "Show source" toggle covers the text.
2. **One sandboxed frame per diagram.** The maintainer first chose this. The
   frame's script requests would fail auth, because the sandboxed frame does not
   send the `SameSite=Strict` cookie. An inline bundle in each frame costs 5.7
   MB of parse and memory per diagram. The maintainer accepted approach 1
   instead.
3. **In-page rendering with `securityLevel: "strict"`.** Simplest, but it needs
   `'unsafe-inline'` in the app `style-src`, which weakens the whole UI.
   Rejected.

For packaging, the maintainer chose the vendored bundle over the npm dependency.
The npm dependency adds about 130 MB of Node packages that only the browser
bundle uses.

## Acceptance criteria and verification

| Criterion                                         | Verification                                                                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A Mermaid block shows a rendered diagram          | Real-browser check `scripts/check-mermaid-diagrams.mjs` in `npm run test:web`                                    |
| Other code blocks render as before                | Browser check: a non-Mermaid fence stays a `<pre>`; review that `web/thread.js` does not pass `mermaid`          |
| Invalid source shows code plus note; rest renders | Browser check with an invalid block between valid content                                                        |
| Wide diagrams scroll inside the panel             | Browser check: scroll container `scrollWidth > clientWidth`; `.vw-body` and the page have no horizontal overflow |
| Mermaid is served locally                         | Route tests for `/mermaid-frame`; browser check records no external request and no CSP violation                 |
| Nix build passes                                  | `nix build .#patchmill`; CI runs `scripts/smoke-serve.mjs` on the Nix result, which requests `/mermaid-frame`    |
| Fence language is kept                            | Unit tests in `src/web/markdown-blocks.test.ts`                                                                  |
| Renderer protocol is safe                         | Unit tests of `createMermaidRenderer` with an in-memory port                                                     |
| Upgrade automation works                          | Unit tests of `scripts/mermaid-upgrade-lib.mjs`; manual `validate-only` dispatch after merge                     |

## Left to the builder

- The exact Mermaid config keys for `useMaxWidth` per diagram type in 12.x.
- The in-viewport size of the renderer frame.
- The wording of `DEPENDENCY-LICENSES.md` headers.

## Companion artifacts

- `docs/mockups/2026-12-05-issue-471-mermaid-diagrams.html`:
  [Full-page mockup](../mockups/2026-12-05-issue-471-mermaid-diagrams.html)

## Visual explanation

The trust boundary is the key decision. Only the sandboxed frame runs Mermaid,
and only an image crosses back into the app page.

```mermaid
flowchart LR
    subgraph App["App page: strict CSP, app origin"]
        MD["markdownBlocks keeps lang"] --> RB["renderBlocks emits pending figure"]
        RB --> HY["hydrateMermaid"]
        HY --> IMG["img with blob: SVG"]
        HY --> PRE["code block and error note"]
    end
    subgraph Frame["Renderer frame: sandbox, opaque origin, no network"]
        DRV["driver"] --> MER["Mermaid strict"]
    end
    HY -- "render id, source" --> DRV
    MER -- "svg or error" --> HY
```

## Planning review

### Entry 1: combined spec and plan review

- Scope: combined pass of the spec and the plan (no planning gate; boundary at
  the start of implementation). Other document in scope: the plan
  `docs/plans/2026-12-05-issue-471-render-mermaid-diagrams-in-specs-and-plans-in-th-plan.md`.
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
