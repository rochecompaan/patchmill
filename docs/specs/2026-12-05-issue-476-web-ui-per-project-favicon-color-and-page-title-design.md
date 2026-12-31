# Per-project favicon color and page title in the Web UI

Issue: [#476](https://github.com/rochecompaan/patchmill/issues/476)

> **Update, 2026-12-30:** The favicon mark was redrawn to match patchmill.dev.
> It now has a larger robot head, eight short spokes, and a dark disc
> (`#020617`). The status dots are gone. The text below describes the earlier
> mark. The color rules did not change.

## Intent

A maintainer can open `patchmill serve` for several projects, each in its own
browser tab. At the moment, all of these tabs look the same. Each tab has the
title `Patchmill` and the same tan favicon. The maintainer cannot find a project
in the tab strip.

After this change, each tab shows the name of its repository in the title. The
favicon is the usual Patchmill mark, but its color comes from the repository
name. The same repository always gets the same color.

## Agreed scope

These decisions come from the issue and the planning conversation with the
maintainer:

- The browser recolors the existing mark and sets it as a `data:` URL on the
  `<link rel="icon">` element. The maintainer chose this approach (option A)
  instead of one static SVG file for each color.
- The app page Content Security Policy gets `data:` in `img-src`. This change is
  necessary, because the current `img-src 'self'` blocks a `data:` favicon.
- The color comes from a fixed palette of clearly different colors. A stable
  hash of the repository name selects the color. The color is not random.
- Only the tan parts (`#c4a882`) of the mark change color. The status dots and
  the dark eyes do not change.
- Only the favicon changes color. The brand mark in the top bar stays tan.
- The title has the form `<repo> · Patchmill`. The title is `Patchmill` until
  the repository data loads.

## Current behavior

- `web/index.html` sets `<title>Patchmill</title>` and
  `<link rel="icon" href="/images/mark.svg" />`. No code changes the title or
  the icon after this.
- `web/images/mark.svg` is a static SVG. It uses `#c4a882` for the wheel ring,
  the spokes, and the robot head. The eyes use `#08090b`. The eight status dots
  use `#39c96b`, `#9a9590`, and `#ff4c4c`.
- `render()` in `web/app.js` reads `meta.repository.name`, where `meta` is
  `current.board ?? current.issue`. It writes that name into `#repository-name`.
  `render()` runs for each page state and for many live updates. Some states
  have no repository data. `navigate()` in `web/controller.js` publishes a
  `loading` state with `board: null` and `issue: null` on each route change.
  `load()` does the same for an error or a missing issue. In these states,
  `meta` is null and `#repository-name` becomes empty.
- `Repository.name` in `src/web/api-types.ts` is the full name, for example
  `rochecompaan/patchmill`. The sample data uses `rochecompaan/patchmill`.
  `scripts/check-serve-layout.mjs` uses `example/sample`.
- `policy()` in `src/web/response-headers.ts` gives the `app` and `sample`
  profiles `img-src 'self'` and `connect-src 'self'` (for `app`). A `data:`
  favicon does not load under this policy. Firefox applies `img-src` to
  favicons.
- `src/web/assets.ts` serves only the files in `publicFiles`. A new browser
  module must go into this list.
- Browser modules in `web/` have unit tests in `src/web/browser-*.test.ts`, for
  example `browser-preferences.test.ts`. They import the module directly.

## Goals

- Each tab title names its repository.
- Each tab favicon has a color that comes from its repository name.
- The color is the same after a reload and after a server restart.
- The colors are easy to see on light and dark tab strips.
- Before the repository data loads, the tab shows the default mark and the title
  `Patchmill`.

## Non-goals

- No server API change. The browser already has the repository name.
- No configuration key to select a color. Two repositories can get the same
  color (see "Collisions").
- No recolor of the top-bar brand mark or of other page parts.
- No letter or badge on the favicon.

## Design

Frontend design applies: this change alters color and imagery in the browser
tab. See "Frontend design" below.

Domain modeling and codebase design do not apply in full. This change adds one
small browser module and changes no domain term, module boundary, or ADR. The
repository has no `docs/adr/` directory. `GLOSSARY.md` has no term for the tab
title or the favicon, and this change needs none.

### Palette

The palette has seven colors. The order is part of the contract, because the
hash selects a color by its index.

| Index | Name    | Hex       | Contrast on `#ffffff` | Contrast on `#202124` |
| ----- | ------- | --------- | --------------------- | --------------------- |
| 0     | blue    | `#3b82f6` | 3.68                  | 4.38                  |
| 1     | red     | `#e5484d` | 3.91                  | 4.11                  |
| 2     | orange  | `#d9660a` | 3.59                  | 4.49                  |
| 3     | green   | `#2b9a40` | 3.62                  | 4.45                  |
| 4     | violet  | `#8b5cf6` | 4.23                  | 3.80                  |
| 5     | teal    | `#0d9488` | 3.74                  | 4.30                  |
| 6     | magenta | `#d6409f` | 4.12                  | 3.90                  |

Each color has a contrast ratio of at least 3:1 on white and on the Chrome dark
tab color `#202124`. On the darker Chrome inactive tab strip `#35363a`, each
color has a ratio of at least 2.8:1. No color is near the default tan `#c4a882`,
so a recolored tab does not look like the default tab. A gold color was rejected
for this reason: its ratio to the tan is 1.14.

The red and green marks are near the red and green status dots. At 16 px, the
dots are small accents, and the eyes stay dark. The issue permits a dot change
only when the dots clash. This design keeps the dots, so the mark keeps its
shape and meaning. The maintainer can ask for a change during review.

### Color selection

`projectColor(name)` returns one palette hex for a repository name:

1. Change the name to lowercase. GitHub and Forgejo names do not depend on case.
2. Compute the 32-bit FNV-1a hash of the UTF-16 code units of the name. Use
   offset basis `0x811c9dc5` and prime `0x01000193` with `Math.imul`.
3. Apply the 32-bit MurmurHash3 finalizer (`fmix32`: shift 16, multiply
   `0x85ebca6b`, shift 13, multiply `0xc2b2ae35`, shift 16). FNV-1a alone mixes
   the low bits poorly for a small modulus. Without the finalizer,
   `rochecompaan/patchmill` and `rochecompaan/patchmill-test` get the same
   color.
4. Make the hash unsigned with `>>> 0`, then return `PROJECT_COLORS[hash % 7]`.
   `Math.imul` returns a signed value, and a signed `%` can give a negative
   index.

The full name selects the color, so two owners with the same repository name can
get different colors. Fixed examples for tests:

| Name                          | Index | Color     |
| ----------------------------- | ----- | --------- |
| `rochecompaan/patchmill`      | 6     | `#d6409f` |
| `rochecompaan/patchmill-test` | 5     | `#0d9488` |
| `example/sample`              | 4     | `#8b5cf6` |

### Collisions

Seven colors cannot keep all projects apart. Two random repositories get the
same color with a probability of 1 in 7. The title still names the repository,
so the maintainer can always find the tab. A larger palette has colors that are
too near each other at 16 px. A per-project color setting is out of scope.

### Title

`pageTitle(name)` returns:

- `Patchmill` when `name` is missing, empty, or only white space.
- `<short> · Patchmill` in all other cases. `<short>` is the text after the last
  `/` in the trimmed name. If the name has no `/`, `<short>` is the full trimmed
  name. If the name ends with `/`, the trimmed name is used.

The tab strip truncates long titles from the end. All repositories of one owner
start with the same owner name, so the full name hides the part that is
different. The top bar continues to show the full name. The separator is a
middle dot with one space on each side (`U+00B7`).

At the moment, no page changes the title for other reasons. Issue pages use the
same title. A later change that adds issue text to the title must keep the
repository name.

### Mark recolor

`recolorMark(svg, color)` replaces each `#c4a882` in the SVG text, in any letter
case, with `color`. It does not change other colors. The mark source stays
`web/images/mark.svg`. The browser does not keep a second copy of the mark.

### Project identity module

A new browser module `web/project-identity.js` owns all of this behavior. It
exports:

- `PROJECT_COLORS`: the frozen palette, in the order above.
- `projectColor(name: string): string`.
- `pageTitle(name: string | null | undefined): string`.
- `recolorMark(svg: string, color: string): string`.
- `createProjectIdentity(deps): { show(name: string | null | undefined): void }`.

`createProjectIdentity` takes these dependencies, so tests can use fakes:

- `setTitle(title: string): void` — in production, sets `document.title`.
- `setIcon(href: string): void` — in production, sets the `href` of
  `link[rel="icon"]`.
- `loadMark(): Promise<string>` — in production, fetches `/images/mark.svg` and
  returns its text.

`show(name)` has these rules:

- For a missing, empty, or white-space name, it does nothing. Before the first
  name, the page keeps the defaults from `index.html`. After a name, the tab
  keeps its identity during the loading, error, and not-found states that
  `render()` shows between loads.
- It does nothing when the trimmed name is the same as the last name that it
  showed. Thus, many renders cause no extra work.
- For a new name, it sets the title from `pageTitle(name)` at once.
- Then it gets the mark. It calls `loadMark()` once and keeps the pending
  promise for later names. When the mark is available, it calls `setIcon` with
  `data:image/svg+xml,` followed by the URI-encoded recolored SVG.
- If `loadMark()` fails, the tab keeps the default icon. The title still
  changes. The module forgets the failed promise, so the next different name
  calls `loadMark()` again. One server shows one repository, so in practice the
  tab keeps the default icon until a reload. This is acceptable: the mark is a
  local static file, and a reload repairs it. A retry for each render of the
  same name could send one request for each live update.
- If the name changes before the mark loads, only the icon for the latest name
  is set. A late result for an old name does not replace it.

`render()` in `web/app.js` creates one identity at start-up and calls
`identity.show(repository?.name)` next to the `#repository-name` update.
`index.html` keeps `<title>Patchmill</title>` and the default icon link. Thus
the page shows the default mark and title until the data loads. `pageTitle`
still returns `Patchmill` for a blank name, so the title format has one owner.

### Server changes

- `policy()` in `src/web/response-headers.ts` gives the `app` profile
  `img-src 'self' data:`. The `sample` profile keeps `img-src 'self'`, because
  sample previews do not set a favicon. The `document` profile does not change.
  A `data:` image cannot run script, so the risk is low. The app page already
  makes all repository text into text nodes.
- `publicFiles` in `src/web/assets.ts` gets `project-identity.js`.

## Approaches

- **Recolor in the browser with a `data:` URL (chosen).** One source for the
  mark, no new server route, and a one-token CSP change.
- **One static SVG for each palette color.** This needs no CSP change. But it
  makes seven copies of the mark that can drift from `mark.svg`. The maintainer
  rejected it.
- **A continuous hue from the hash.** This gives more values, but near hues look
  the same at 16 px, and some hues have low contrast. Rejected.

## Frontend design

Frontend design applies, because the change alters color and imagery in the
browser tab. The issue and the existing mark set the visual direction. The
mark's shape does not change. Only the color of the tan parts changes. The
generic frontend-design guidance about a new aesthetic does not apply, because
the issue fixes the shape and asks only for a color per project. The palette
uses mid-light colors with a contrast of at least 3:1 on light and dark tab
strips (see "Palette").

The mockup shows a browser window with three project tabs, in a light and a dark
tab strip, at desktop and mobile widths. It also shows the default tab before
the data loads.

## Acceptance criteria and verification

| Criterion                                                                  | Verification                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two servers for different repositories show different colors and titles.   | Unit tests: `projectColor` gives different colors for `rochecompaan/patchmill` and `rochecompaan/patchmill-test`; `pageTitle` names each repository. Browser check: the title is `sample · Patchmill` and the icon is a `data:` URL. |
| A reload or a server restart keeps the same color for the same repository. | Unit tests pin fixed name-to-color examples. The function uses no random value, no time, and no server state.                                                                                                                        |
| Before the data loads, the page shows the default mark and title.          | `web/index.html` keeps the defaults. Unit tests: a blank or missing name causes no `setTitle` or `setIcon` call; `pageTitle` returns `Patchmill` for a blank name.                                                                   |
| The tab keeps its identity when a later state has no repository data.      | Unit test: after a name, `show(undefined)` and `show("")` cause no call. Browser check: the title stays the same after navigation to an issue page.                                                                                  |
| Tests cover the name-to-color mapping and the title format.                | `src/web/browser-project-identity.test.ts`.                                                                                                                                                                                          |
| The `data:` favicon is allowed.                                            | `src/web/response-headers.test.ts` asserts `img-src 'self' data:` for the app profile and no `data:` for the sample profile.                                                                                                         |

## Companion artifacts

- `docs/mockups/2026-12-05-issue-476-project-tab-identity.html`:
  [Full-page mockup](../mockups/2026-12-05-issue-476-project-tab-identity.html)

## Visual explanation

The flow from a page render to the tab title and favicon:

```mermaid
flowchart LR
    R["render() in app.js"] -->|repository.name| S["identity.show(name)"]
    S -->|blank name, or same name as last shown| X[do nothing]
    S -->|new name| T["setTitle(pageTitle(name))"]
    S -->|new name with text| L["loadMark() once"]
    L -->|SVG text| C["recolorMark(svg, projectColor(name))"]
    C -->|name is still the latest| I["setIcon(data:image/svg+xml,...)"]
    L -->|fails| D[keep default icon]
```

Color selection for one name:

```text
projectColor("rochecompaan/patchmill")
  lowercase           -> "rochecompaan/patchmill"
  fnv1a32             -> 32-bit hash
  fmix32              -> mixed hash
  mixed % 7           -> 6
  PROJECT_COLORS[6]   -> "#d6409f" (magenta)
```

## Planning review

### Pass 1: combined review of spec and plan

- Scope: this spec and the plan
  `docs/plans/2026-12-05-issue-476-web-ui-per-project-favicon-color-and-page-title-plan.md`,
  at the start of implementation (no gate).
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base: `main` at `4ef5be42ac0b36d8a27a8babe3562e7330c0be6f`.
- Survey: the reviewer read `web/controller.js`, `web/app.js`, `web/index.html`,
  `web/images/mark.svg`, `web/artifacts.js`, `web/links.js`,
  `src/web/response-headers.ts`, `src/web/assets.ts`, the CSP and asset tests,
  `scripts/check-serve-layout.mjs`, `tsconfig.quality.json`, and
  `eslint.config.js`. It recomputed the hash examples and the contrast ratios.
  It confirmed that the `data:` CSP change opens no new image path: the only app
  `<img>` sinks go through `safePreviewUrl`, which allows only `/samples/`.
- Findings:
  - B1 (blocker): a blank name reset the title and icon, but `navigate()` and
    `load()` publish states without repository data on each route change and
    error. **Accepted:** a blank name now does nothing; "Current behavior", the
    `show` rules, the acceptance table, and the diagram changed.
  - S1: the Chromium check cannot see a CSP block. **Accepted** in the plan.
  - S2: the hash needs `>>> 0` before `% 7`. **Accepted:** "Color selection"
    step 4.
  - S3: plan caching wording. **Accepted** in the plan.
  - S4: a failed mark load does not retry in practice. **Accepted:** the `show`
    rules now state this and the reason. A retry for each render was rejected,
    because it can send one request for each live update.
  - S5: the mockup did not name its spec. **Accepted:** the mockup now names it.
- Limits: the reviewer did not open a browser or run the full suites. Firefox
  favicon CSP behavior was not verified in this environment.

### Pass 2: scoped confirmation

- Same reviewer agent, model, thinking, and base.
- Result: B1 and S1 to S5 resolved. No new blocker.
- Final body SHA-256:
  `3e450e97e26eaaf4d99a17d7ee8028229926cbc4f11cd83646acd9901a2539cc`
- Outcome: `ready`
