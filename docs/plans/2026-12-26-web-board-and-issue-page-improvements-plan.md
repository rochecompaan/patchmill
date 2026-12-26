# Web Board and Issue Page Improvements (Part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or superpowers:executing-plans to
> implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Give labels solid host colours, make the board easy to move and add a
Rows view, and open the issue page at the latest message under a one-line
header.

**Architecture:** The host adapters keep label colours from the listing that
they already fetch, and the board projection passes them to the browser. The
browser client keeps its "rebuild the page on each update" model. Small new
modules own what must survive a rebuild: board positions, the issue page scroll
position and the compact header. `web/app.js` only connects them.

**Tech Stack:** TypeScript on Node, plain JavaScript with JSDoc types in `web/`,
CSS, the Node test runner, and headless Chromium for the browser checks.

**Spec:**
[`docs/specs/2026-12-26-web-board-and-issue-page-improvements-design.md`](../specs/2026-12-26-web-board-and-issue-page-improvements-design.md)

**Visual reference:** `docs/mockups/web/run-once-workflow.html`, **Proposed**.
Its CSS is in `docs/mockups/web/src/board.css` and `issue.css`. Copy the rules
that a task names, without the `.proposed` prefix. Do not copy rules for
`.peek`, `.lot`, `.queue`, `.model` or `.seg`: they belong to later parts.

## Pull requests

| Pull request | Tasks | Title                                                          |
| ------------ | ----- | -------------------------------------------------------------- |
| 1. Labels    | 1–2   | `feat(web): show labels in their host colours`                 |
| 2. Board     | 3–4   | `feat(web): add a rows view and easier board scrolling`        |
| 3. Issue     | 5–7   | `feat(web): open issues at the latest message` (`Closes #482`) |

Merge them in this order. Rows use the label helper from Task 2, and Tasks 3–6
all change `web/app.js`. Start each one from an up-to-date `main` in its own
worktree. The spec, this plan and the mockup are on
`docs/web-board-improvements` and must reach `main` first. Run `npm ci` in each
new worktree.

## Global Constraints

- No framework, build step or new npm dependency.
- No extra host requests. No change to how Patchmill chooses, starts or reports
  runs.
- Only `listOpenIssues` fills `labelColors`. Issue sync, stored issues and agent
  prompts do not change.
- Set label colours with `style.setProperty`. Never write an inline `style`
  attribute in HTML; the content security policy blocks it.
- Add every new `web/` file to `publicFiles` in `src/web/assets.ts`.
- Smooth movement only on a click or a key press, and only when
  `matchMedia("(prefers-reduced-motion: reduce)")` does not match. Everything
  else uses `behavior: "instant"`. Never set `scroll-behavior` in CSS.
- "At the end" means within 120 px of the end of the page.
- The local storage key is `patchmill-board-view`.
- Do not add Queue, issue text, images or a model menu.

## Review Focus

- A label named `constructor` or `__proto__` without a colour must be neutral,
  not take a value from the object prototype (Task 2 test).
- Browser Back from an issue must restore the board position, not the issue's
  scroll position. The browser restores scroll by itself unless that is turned
  off (Task 3 check).
- A focused control in the compact header must keep focus through a live update.
  An `inert` element cannot take focus, so the header must be shown before focus
  is restored (Task 6 check).
- Closing a document that was opened from a board link (`?artifact=`) must not
  throw the reader from the latest message to the top (Task 5 check).
- A phase change that moves a card must not lose the position of the other
  columns (Task 3 check).

## File Structure

| File                          | Responsibility                                                |
| ----------------------------- | ------------------------------------------------------------- |
| `src/host/label-colors.ts`    | Read valid colours from raw host labels                       |
| `web/labels.js`               | Text colour rule and the label element                        |
| `web/board-parts.js`          | The stage list, and card state shared by both views           |
| `web/board-rows.js`           | The Rows view                                                 |
| `web/board-position.js`       | Keep and restore board positions; arrow buttons and keys      |
| `web/view-switch.js`          | The switch in the top bar                                     |
| `web/latest.js`               | Open at the end, follow, count new entries, the Latest button |
| `web/compact-header.js`       | The compact header: element, visibility and pin               |
| `scripts/check-web-board.mjs` | Browser checks for the board                                  |

---

## Part 1: Labels

### Task 1: Keep label colours in the host listing

**Files:**

- Create: `src/host/label-colors.ts`, `src/host/label-colors.test.ts`
- Modify: `src/host/types.ts`, `src/host/github-gh.ts`,
  `src/host/forgejo-tea.ts`
- Test: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`

**Interfaces:**

- Produces: `Issue.labelColors?: Readonly<Record<string, string>>` (label name
  to `#rrggbb`, lower case; absent when no label has a valid colour).
- Produces:
  `labelColors(labels: readonly { name: string; color?: unknown }[]): Pick<Issue, "labelColors">`

- [ ] **Step 1: Write the failing test** in `label-colors.test.ts`

```ts
test("labelColors keeps valid colours and drops the rest", () => {
  const { labelColors: colors } = labelColors([
    { name: "bug", color: "D73A4A" },
    { name: "Bug", color: "#0e8a16" },
    { name: "short", color: "fff" },
    { name: "css", color: "red;x" },
    { name: "none" },
    { name: "null", color: null },
    { name: "__proto__", color: "ffffff" },
  ]);
  assert.deepEqual(Object.entries(colors!), [
    ["bug", "#d73a4a"],
    ["Bug", "#0e8a16"],
    ["__proto__", "#ffffff"],
  ]);
  assert.deepEqual(labelColors([{ name: "none" }]), {});
});
```

- [ ] **Step 2: Write one adapter test in each host test file.** Give the raw
      issue `labels: [{ name: "bug", color: "D73A4A" }]`. Assert that
      `listOpenIssues()` returns `labelColors: { bug: "#d73a4a" }` and that
      `listIssuesSince()` returns an issue without the key `labelColors`.
- [ ] **Step 3: Run the tests.** Run:
      `node --test src/host/label-colors.test.ts src/host/github-gh.test.ts src/host/forgejo-tea.test.ts`.
      Expected: the new tests fail.
- [ ] **Step 4: Implement.** Build the map with `Object.fromEntries`, which
      stores `__proto__` as a normal key. Spread `labelColors(raw.labels)` in
      the `listOpenIssues` mapping of each adapter only, next to
      `listedBlockerCount` in the GitHub adapter. Extend the comment there: the
      colours, too, belong only to the live listing. Add `color?: unknown` to
      the two raw label types.
- [ ] **Step 5: Run the tests again.** Expected: all pass. The existing exact
      `deepEqual` tests pass unchanged, because their labels have no colour.
- [ ] **Step 6: Commit** `feat(host): keep label colours in the issue listing`

### Task 2: Draw solid labels

**Files:**

- Create: `web/labels.js`, `src/web/browser-labels.test.ts`
- Modify: `src/web/api-types.ts`, `src/web/board-projection.ts`,
  `src/web/samples/board.ts`, `src/web/assets.ts`, `web/board.js`,
  `web/issue.js`, `web/styles/board.css`, `web/styles/issue.css`
- Test: `src/web/board-projection.test.ts`, `src/web/file-run-data.test.ts`

**Interfaces:**

- Consumes: `Issue.labelColors` from Task 1.
- Produces:
  `interface Label { readonly name: string; readonly color: string | null }`
- Produces, in `web/labels.js`: `labelInk(color: string): "#ffffff" | "#000000"`
  and `renderLabel(doc: Document, label: Label): HTMLSpanElement`

- [ ] **Step 1: Write the failing tests**

```ts
test("labelInk picks white from a contrast of 4.5:1, and black below it", () => {
  assert.equal(labelInk("#000000"), "#ffffff");
  assert.equal(labelInk("#ffffff"), "#000000");
  assert.equal(labelInk("#767676"), "#ffffff"); // 4.54:1
  assert.equal(labelInk("#777777"), "#000000"); // 4.48:1
  assert.equal(labelInk("#fbca04"), "#000000");
});
```

In `board-projection.test.ts`, project an issue with
`labels: ["bug", "constructor"]` and `labelColors: { bug: "#d73a4a" }`. Assert
labels
`[{ name: "bug", color: "#d73a4a" }, { name: "constructor", color: null }]`.

In `file-run-data.test.ts`, replace the `labels[0]?.tone` assertion with
`labels[0]` equal to the ready label's name and `color: null`.

- [ ] **Step 2: Run the three test files.** Expected: they fail.
- [ ] **Step 3: Change the server.** Replace `tone` with `color` in `Label` and
      in `projectBoardIssue`. Look a colour up with `Object.hasOwn`. Remove
      `names` and the `labels` input of the projection if nothing else uses
      them. Set these sample colours: `agent-ready` `#2ea043`, `bug` `#d73a4a`,
      `needs-info` `#8957e5`, `blocked` `#d876e3`, `priority:critical`
      `#b60205`, `priority:high` `#d93f0b`, `priority:medium` `null`. The last
      one keeps the neutral style visible in the sample.
- [ ] **Step 4: Implement `web/labels.js`.** Use the WCAG relative luminance:
      white when `1.05 / (luminance + 0.05) >= 4.5`. `renderLabel` returns
      `span.label`. With a colour, it also sets the class `is-colored` and the
      properties `--label` and `--label-ink`.
- [ ] **Step 5: Style it.** Remove `.l-ready`, `.l-info`, `.l-unsuitable` and
      `.l-blocked`. `.label` has background `var(--panel-2)`, colour
      `var(--text)`, weight 600 and no wrap. `.label.is-colored` uses the two
      properties and the border
      `color-mix(in srgb, var(--label-ink) 25%, transparent)`.
- [ ] **Step 6: Use it.** `web/board.js` draws labels with `renderLabel`.
      `renderHeader` in `web/issue.js` adds `div.ihead-labels` after
      `.ihead-top` when the issue has labels. Copy the `.ihead-labels` rule from
      the mockup.
- [ ] **Step 7: Verify.** Run `npm test`, `npm run lint` and `npm run test:web`.
      Expected: all pass. Run `patchmill serve --sample` from the checkout and
      look at the board and issue 247 in both themes.
- [ ] **Step 8: Commit** `feat(web): show labels in their host colours`

---

## Part 2: Board

### Task 3: Columns that fill the window and keep their position

**Files:**

- Create: `web/board-parts.js`, `web/board-position.js`,
  `scripts/check-web-board.mjs`
- Modify: `web/board.js`, `web/app.js`, `web/styles/board.css`,
  `web/index.html`, `src/web/assets.ts`, `package.json`, `README.md`

**Interfaces:**

- Produces, in `web/board-parts.js`:
  - `STAGES: readonly (readonly [id: ColumnId, name: string, description: string])[]`,
    moved from `web/board.js` without changes
  - `stateClass(issue: IssueSummary): string`: the existing card class rule
  - `runMarkers(doc: Document, issue: IssueSummary): HTMLElement[]`: the
    existing markers, Terminal and pull request labels
- Produces, in `web/board-position.js`:
  - `createBoardPosition(mount: HTMLElement): { capture(): void; restore(): void; move(direction: -1 | 1): void }`
- DOM contract: the board root is `section[data-board-view="columns" | "rows"]`.
  Each column's `.cards` has `data-column="<ColumnId>"`. The arrows are
  `button.board-arrow[data-action="board-left" | "board-right"]`.

- [ ] **Step 1: Write the browser check** `scripts/check-web-board.mjs`. Use
      `openBrowser` from `scripts/browser-session.mjs` and `startServeServer`
      with a source whose `snapshot()` returns a sample that the script can
      change. Give Triage 40 issues. Cause an update by changing a title and
      dispatching `visibilitychange` on `document`. Fail on any page exception.
      Assert:
  1. At 1440×900 and 390×844, the page has no vertical or sideways overflow, and
     `.board` ends at the bottom of the window.
  2. The left arrow is hidden at the start. Repeated clicks on the right arrow
     bring the Blocked column fully into view, and then the right arrow is
     hidden and focus is on the left arrow.
  3. The Right Arrow key moves the board. It does not move it with Ctrl held,
     with the name dialog open, with focus in `#name-input`, or with the waiting
     menu open.
  4. Set the board's sideways position and the scroll positions of Triage and
     Ready, and focus a visible card link. After an update that also moves a
     card from Ready to Planning, all three positions and the focus stay.
  5. Focus the right arrow. After an update, it still has focus.
  6. Open an issue from the board, scroll the issue page, and go back with
     `history.back()`. The board has its earlier positions.

- [ ] **Step 2: Add the script to `test:web`** in `package.json`, after
      `check-serve-layout.mjs`. Update the description of `test:web` in
      `README.md`. Run `node scripts/check-web-board.mjs`. Expected: it fails on
      assertion 1.
- [ ] **Step 3: Move the shared parts** to `web/board-parts.js`, and use them in
      `web/board.js`.
- [ ] **Step 4: Change the layout.** Copy the `.board-shell` and `.board-arrow`
      rules from the mockup, but leave out `scroll-behavior`. Set the board to
      `height: calc(100dvh - var(--topbar-h))` and `min-height: 320px`. Add
      `icon-left` and `icon-right` symbols to `web/index.html`. The arrows have
      the accessible names "Earlier stages" and "Later stages".
- [ ] **Step 5: Implement `web/board-position.js`.**
  - It stores one entry for each view: the sideways position, the scroll
    position of each column by ID, and `window.scrollY`. It also stores the
    focused control, by `href` for a link and by `data-action` or `data-stage`
    for a button.
  - `capture()` does nothing when no board is on screen. `restore()` puts back
    the entry of the view on screen, or scrolls to the top without one.
  - Move the existing focus logic from `render()` here: a focused link that was
    visible before the update is scrolled into view after it. "Visible" must now
    also consider the column that contains the link.
  - `move()` scrolls by
    `columnWidth * Math.max(1, Math.floor(clientWidth / columnWidth) - 1)`,
    where `columnWidth` includes the gap.
  - It updates the arrows after `restore()`, on scroll and on resize. When a
    focused arrow becomes hidden, focus moves to the other arrow.
- [ ] **Step 6: Connect it in `web/app.js`.** Set
      `history.scrollRestoration = "manual"`. In `render()`, call `capture()`
      before `replaceChildren`, and `restore()` after it when a board is on
      screen. Remove the old board code from `render()`. Add the two actions and
      the arrow keys.
- [ ] **Step 7: Verify.** Run `npm test`, `npm run lint`, `npm run test:web` and
      `node scripts/check-real-board.mjs`. Expected: all pass.
- [ ] **Step 8: Commit** `feat(web): keep the board in the window and its place`

### Task 4: Rows view and the view switch

**Files:**

- Create: `web/board-rows.js`, `web/view-switch.js`
- Modify: `web/board.js`, `web/page.js`, `web/preferences.js`, `web/app.js`,
  `web/index.html`, `web/styles/base.css`, `web/styles/board.css`,
  `src/web/assets.ts`, `scripts/check-web-board.mjs`
- Test: `src/web/browser-preferences.test.ts`

**Interfaces:**

- Consumes: `renderLabel` (Task 2); `STAGES`, `stateClass`, `runMarkers` and
  `createBoardPosition` (Task 3).
- Produces, in `web/preferences.js`: `type BoardView = "columns" | "rows"`,
  `readBoardView(storage): BoardView` and
  `saveBoardView(storage, view: BoardView): void`
- Produces:
  `renderRows(doc, data: BoardResponse, opened: ReadonlySet<ColumnId>): HTMLElement`
- Produces:
  `renderBoard(doc, data, options?: { view: BoardView; opened: ReadonlySet<ColumnId> })`,
  with Columns and an empty set as the default. `renderPage` takes the same
  `options` as its last parameter.
- Produces:
  `mountViewSwitch(root: HTMLElement, options: { view: BoardView; onSelect(view: BoardView): void }): { update(view: BoardView, onBoard: boolean): void }`

- [ ] **Step 1: Write the failing test**

```ts
test("the board view falls back to columns", () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
  assert.equal(readBoardView(storage), "columns");
  saveBoardView(storage, "rows");
  assert.equal(map.get("patchmill-board-view"), "rows");
  assert.equal(readBoardView(storage), "rows");
  map.set("patchmill-board-view", "queue");
  assert.equal(readBoardView(storage), "columns");
  assert.equal(readBoardView(null), "columns");
  assert.doesNotThrow(() => saveBoardView(null, "rows"));
});
```

- [ ] **Step 2: Add browser checks** to `check-web-board.mjs`:
  1. A click on **Rows** shows seven stages in the order of `STAGES`, sends no
     request, and sets `aria-pressed`. A page reload opens Rows again.
  2. Triage shows six lines and "Show 34 more". After a click, it shows 40 lines
     and "Show fewer", and the button has focus. After an update, it still shows
     40 lines, and the page scroll position and the focus stay.
  3. An empty stage shows "Nothing here".
  4. A blocked issue shows its blocked reason. An active issue shows its step.
  5. Each view keeps its own position when the reader switches between them, and
     Rows keeps its position after a visit to an issue.
  6. The arrow keys do not move the page in Rows.
  7. The switch is hidden on an issue page.
  8. At 320, 390, 700 and 1000 px, in both views, the page has no sideways
     overflow and the top bar's `scrollWidth` equals its `clientWidth`. Use a
     name of 32 characters and one waiting issue.
  9. At 390 px, `#me-name` is not visible, and the accessible name of
     `.name-chip` contains the full name.

- [ ] **Step 3: Run both.** Expected: they fail.
- [ ] **Step 4: Implement the preference functions and `renderRows`.** Follow
      `line()` and `rows()` in the mockup's `board.js`, without the side panel
      button. The note is `blockedReason ?? step`. The step shows only when
      `presentationFor(issue).showStep` is true, as on the cards. The button has
      `data-action="toggle-stage"`, `data-stage` and `aria-expanded`. Copy the
      `.line*`, `.lines`, `.rows`, `.stage*` and `.more` rules, and remove the
      grid track for the side panel button.
- [ ] **Step 5: Implement the switch.** Put a `div#view-switch` before the theme
      switch in `web/index.html`. It is a `role="group"` named "Board view" with
      two buttons, "Columns" and "Rows". Copy the `.view-switch` rules, both
      narrow-window rules, and the two icon paths from the mockup's `views.js`.
- [ ] **Step 6: Connect it in `web/app.js`.** Keep the view and the opened
      stages in memory. A change of view saves the choice and calls `render()`
      with the loaded data. `updateName()` sets the `aria-label` of `.name-chip`
      to `<name>, change the name others see`.
- [ ] **Step 7: Verify.** Run `npm test`, `npm run lint` and `npm run test:web`.
      Expected: all pass. Compare both views with the mockup in both themes, on
      a desktop and a phone-sized window.
- [ ] **Step 8: Commit** `feat(web): add a rows view to the board`

---

## Part 3: Issue page

### Task 5: Open at the latest message

**Files:**

- Create: `web/latest.js`, `src/web/browser-latest.test.ts`
- Modify: `web/app.js`, `web/index.html`, `web/styles/issue.css`,
  `src/web/assets.ts`, `scripts/check-web-session.mjs`,
  `scripts/check-serve-layout.mjs`

**Interfaces:**

- Produces, in `web/latest.js`:
  - `entryCount(detail: IssueDetail): number`: thread entries, plus session
    entries unless the session has ended
  - `createEntryCounter(): { update(total: number, atEnd: boolean): number }`,
    which returns the number of new entries
  - `createLatest(mount: HTMLElement): { capture(): void; restore(state: PageState): boolean; jump(): void; dispose(): void }`.
    `restore` returns true on the first render of a visit.

- [ ] **Step 1: Write the failing test**

```ts
test("the counter counts entries that arrive while the reader is away", () => {
  const counter = createEntryCounter();
  assert.equal(counter.update(10, true), 0);
  assert.equal(counter.update(12, false), 2);
  assert.equal(counter.update(12, false), 2); // longer text, same entry
  assert.equal(counter.update(14, false), 4);
  assert.equal(counter.update(11, false), 0); // the session ended
  assert.equal(counter.update(12, false), 1);
  assert.equal(counter.update(12, true), 0);
});
```

Add a test for `entryCount` with no session, a live session and an ended
session.

- [ ] **Step 2: Add browser checks** to `check-web-session.mjs`. Give the issue
      a thread of 60 messages for this part:
  1. A direct link opens at the end. The Latest button is hidden.
  2. At the end, a pushed entry keeps the page at the end.
  3. At 400 px from the end, a pushed entry does not move the page, and the
     button says "1 new ↓". A second one gives "2 new ↓". A click goes to the
     end and hides the button.
  4. At 400 px from the end with nothing new, the button says "Latest ↓".
  5. Opening a tool step at the end does not change `scrollY`.
  6. At 400 px from the end, adding `?artifact=<id>` to the address opens the
     document. After it closes, `scrollY` is unchanged. Then open the board and
     follow a link with `?artifact=`. After the document closes, the page is at
     the end.
  7. An issue without entries opens at the top.
  8. The first request for the issue fails with status 500. After **Retry**, the
     page opens at the end.
  9. With a session of three entries that ends, the button does not show a
     negative or wrong count.

- [ ] **Step 3: Run both.** Expected: they fail.
- [ ] **Step 4: Implement `web/latest.js`.**
  - `capture()` records `scrollY` and whether the page is at the end, but only
    when an issue is on screen. A loading page in between must not overwrite
    them.
  - A visit starts on the first ready render of an issue number. It ends when
    the route is no longer that issue. Loading, an error and a new `artifact`
    value do not end it.
  - `restore(state)` goes to the end on the first render of a visit with
    entries, and to the top without entries. Later, it goes to the end if the
    reader was there, and otherwise to the recorded position.
  - After the first render, wait for `document.fonts.ready`. Go to the end again
    only when the visit is the same and `scrollY` is still the value that this
    module set.
  - The button is `button.jump[data-action="latest"]` at the start of
    `.composer`. Copy the `.jump` rules from the mockup. It is not a live
    region. When it hides while it has focus, focus moves to `#app`.
- [ ] **Step 5: Connect it in `web/app.js`.** Replace the `scrollY` and `follow`
      code in `render()`. Call `restore()` after `viewState.restore()` and
      before `openLinkedArtifact()`.
- [ ] **Step 6: Update existing checks.** `check-serve-layout.mjs` clicks
      `.control button` by screen position. Scroll to the top before each of
      those clicks.
- [ ] **Step 7: Verify.** Run `npm test`, `npm run lint`, `npm run test:web`,
      `node scripts/check-issue-thread-layout.mjs` and
      `node scripts/check-real-board.mjs`. Expected: all pass.
- [ ] **Step 8: Commit** `feat(web): open issues at the latest message`

### Task 6: Collapse the issue header

**Files:**

- Create: `web/compact-header.js`
- Modify: `web/issue.js`, `web/view-state.js`, `web/app.js`, `web/index.html`,
  `web/styles/issue.css`, `src/web/assets.ts`, `scripts/check-web-session.mjs`

**Interfaces:**

- Consumes: `restore(): boolean` from Task 5, which marks a new visit.
- Produces, in `web/compact-header.js`:
  - `renderCompactHeader(doc: Document, issue: IssueSummary, header: HTMLElement): HTMLElement`,
    which returns `div.compact-slot > div.compact`
  - `createCompactHeader(mount: HTMLElement): { carry(): void; sync(): void; pin(on: boolean): void; reset(): void; dispose(): void }`

- [ ] **Step 1: Add browser checks** to `check-web-session.mjs`, with the thread
      of 60 messages:
  1. At the top, the compact header is `inert`. At the end, it shows the number,
     title, phase, status and **Pause**, and is at most 50 px high. There is one
     `h1` on the page.
  2. Scrolling across the point where it appears does not change the height of
     the document.
  3. The show button pins the full header below the top bar and moves focus to
     the collapse button. The collapse button does the reverse. In both cases,
     the first visible message does not move. `aria-expanded` is `false` on the
     show button and `true` on the collapse button.
  4. The pin survives a pushed update. It is gone on the next visit.
  5. With focus on the compact **Pause**, a pushed update keeps focus on that
     copy. A change from **Pause** to **Resume** moves focus to the compact
     **Resume**.
  6. With focus on the compact **Pause**, scrolling to the top moves focus to
     the full header's **Pause**. With focus on the show button, it moves to the
     `h1`.
  7. At 390×664 with a stop reason of 30 lines, a pinned header is at most 60%
     of the window height and does not cover the message box.
  8. At 390 px, a long title ends with an ellipsis, only the status dot shows,
     and the page has no sideways overflow.
  9. Shift+Tab from the message box to a link in the thread leaves that link
     fully below the compact header.

- [ ] **Step 2: Run it.** Expected: it fails on assertion 1.
- [ ] **Step 3: Render the compact header** between the full header and the
      thread. Copy the `.mini*` rules from the mockup as `.compact*`, and
      `.is-pinned` and `.head-collapse`. The main button is a clone of
      `.control [data-action]`, if there is one. The buttons are
      `data-action="pin-header"` ("Show the full header") and
      `data-action="unpin-header"` ("Collapse the header"). Put the collapse
      button in `.ihead-top` but outside `.control`, because `web/view-state.js`
      and the browser checks take the first button in `.control` as the main
      button.
- [ ] **Step 4: Change the header CSS.** `.ihead` is `position: relative` with
      `z-index: 3`. Remove the `max-height: 900px` exception. A pinned header is
      sticky below the top bar with `z-index: 5`, `max-height: 60dvh` and
      `overflow-y: auto`. Set
      `html:has(.compact) { scroll-padding-top: calc(var(--topbar-h) + 54px) }`.
- [ ] **Step 5: Implement `createCompactHeader`.**
  - `sync()` shows the compact header when it is not pinned, `scrollY > 0`, and
    the slot is at the bottom of the top bar. It runs on scroll, on resize and
    after each render.
  - `carry()` applies the last known visibility and pin to new elements, without
    measuring. `render()` calls it directly after `replaceChildren`, so that
    `viewState.restore()` can focus a control in the compact header.
  - `pin()` measures the top of `.thread` before and after the change, and
    scrolls by the difference. The height limit can change the layout.
- [ ] **Step 6: Tell the two copies apart in `web/view-state.js`.** Record
      whether the focused control was inside `.compact`, and match only controls
      in the same place. Use the same rule for the fallback main button.
- [ ] **Step 7: Update the stop reason checks** in `check-web-session.mjs`. The
      element after `.ihead` is now the slot, so select `.thread` instead.
- [ ] **Step 8: Verify.** Run the same commands as Task 5, Step 7. Expected: all
      pass. Look at issues 227, 247 and 263 in both themes, on a desktop and a
      phone-sized window.
- [ ] **Step 9: Commit** `feat(web): collapse the issue header on scroll`

### Task 7: Bring the mockup up to date

**Files:**

- Modify: `docs/mockups/web/src/*`, `docs/mockups/web/run-once-workflow.md`,
  `docs/mockups/web/run-once-workflow.html` (built)

No new automated test: this is a design document. The build and a browser look
are the verification.

- [ ] **Step 1: Give mockup labels a `color`** instead of a `tone` in
      `data.mjs`.
- [ ] **Step 2: Remove from Proposed what the client now does:** label painting,
      the Columns changes, Rows, the compact header, and opening at the end.
      Keep the Queue view, the side panel, images and the model menu. Queue is a
      third button in the real view switch.
- [ ] **Step 3: Update the notes.** Move the finished points from "Proposed
      changes" to a short "Now in the client" list.
- [ ] **Step 4: Build and check.** Run `node docs/mockups/web/src/build.mjs`.
      Open **Current** and **Proposed** in Chromium, and visit the board and
      each issue in the bar at the top. Expected: no page errors, and Proposed
      still has all three views. Run `npm run lint`.
- [ ] **Step 5: Commit** `docs(mockup): move shipped changes to the client`

## Before each pull request

- [ ] Run `npm test`, `npm run lint` and `npm run test:web` once more on the
      final commit.
- [ ] Check the pull request against the matching part of the spec.
- [ ] Add screenshots of both themes, at 1440 px and 390 px, to the pull
      request.
