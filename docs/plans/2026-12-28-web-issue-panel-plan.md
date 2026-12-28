# Issue Side Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or superpowers:executing-plans to
> implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Let a maintainer read an issue's description and comments in a side
panel, from the board and from the issue page.

**Architecture:** A new request, `GET /api/issues/<number>/text`, returns the
description and comments as `TextBlock` data. It reads them from the
control-plane database, or from the host through a small cache. In the browser,
one store loads the texts of the issues on screen, and one renderer draws them,
for the panel and for the issue page before its first run. The panel is outside
`#app`, so the "rebuild the page on each update" model does not touch it.

**Tech Stack:** TypeScript on Node, plain JavaScript with JSDoc types in `web/`,
CSS, the Node test runner, and headless Chromium for the browser checks.

**Spec:**
[`docs/specs/2026-12-28-web-issue-panel-design.md`](../specs/2026-12-28-web-issue-panel-design.md)

**Visual reference:** `docs/mockups/web/run-once-workflow.html`, **Proposed**.
Its rules are in `docs/mockups/web/src/peek.css`, and the `.peek-*` and `.line`
rules in `board.css`. Copy them without the `.proposed` prefix. Do not copy
rules for `.lot`, `.queue`, `.model`, `.md-image` or `.lightbox`: they belong to
later parts.

## Pull requests

| Pull request | Tasks | Title                                                                 |
| ------------ | ----- | --------------------------------------------------------------------- |
| 1. Server    | 1–3   | `feat(web): serve issue text and comments`                            |
| 2. Browser   | 4–7   | `feat(web): read issues and comments in a side panel` (`Closes #432`) |

Pull request 1 is on `feat/web-issue-panel`, with the spec, this plan and the
mockup. Start pull request 2 from an up-to-date `main`, after the first one is
merged, in its own worktree. Run `npm ci` in each worktree.

## Global Constraints

- No framework, build step or new npm dependency.
- No host request for each card. Only an open panel, or an issue page without
  entries, causes a request for issue text.
- Descriptions and comments leave the server as `TextBlock` data, never as HTML.
- Command output never appears in a response.
- Only `listOpenIssues` and the control-plane board fill `commentCount`. Issue
  sync, stored issues and agent prompts do not change.
- The server keeps a host answer for 30 seconds. The browser asks again every 60
  seconds, only while the tab is visible.
- The panel is up to 480 px wide. The page makes room for it from 1100 px. At
  760 px and below it takes the full width, and `#app` is `inert`.
- Copy, exactly: "No comments yet", "No description", "Try again".
- Add every new `web/` file to `publicFiles` in `src/web/assets.ts`.
- Do not add images, Queue or a model menu.

## Review Focus

- A reader at the latest message opens the panel. The messages become narrower
  and the page longer, but the reader must still be at the latest message (Task
  5 check).
- The first message arrives while the reader is far down in the issue text. The
  page must show that message, not a random place in a much shorter page (Task 6
  check).
- The answer for the first issue arrives after the reader opened the panel for a
  second issue. The panel must show the second one (Task 4 test).
- An issue moves to another column, or leaves the board, while its panel is
  open. The panel must stay open, and closing it must not lose the focus (Task 5
  check).
- A host account was deleted, so a comment has no author. The other comments
  must still show (Task 1 test).

## File Structure

| File                             | Responsibility                                               |
| -------------------------------- | ------------------------------------------------------------ |
| `src/web/issue-text.ts`          | Remove HTML comments; make the response from an `Issue`      |
| `src/web/issue-text-cache.ts`    | Host answers: 30 seconds, one request at a time, old answers |
| `src/web/samples/issue-texts.ts` | Text and comments for `--sample`                             |
| `web/issue-texts.js`             | Load and refresh the texts of the issues on screen           |
| `web/issue-text.js`              | Draw a description and its comments, and the buttons         |
| `web/issue-panel.js`             | The panel: open, change, close, focus, width                 |
| `web/styles/issue-panel.css`     | The panel, the posts and the buttons                         |
| `scripts/check-web-panel.mjs`    | Browser checks for all of this                               |

---

## Part 1: Server

### Task 1: Comment count and missing authors in the host adapters

**Files:**

- Modify: `src/host/types.ts`, `src/host/github-gh.ts`,
  `src/host/forgejo-tea.ts`, `src/web/api-types.ts`,
  `src/web/board-projection.ts`, `src/web/control-plane-board.ts`,
  `src/web/samples/board.ts`
- Test: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`,
  `src/web/board-projection.test.ts`, `src/web/control-plane-board.test.ts`

**Interfaces:**

- Produces: `Issue.commentCount?: number`, absent when unknown.
- Produces: `IssueSummary.commentCount: number | null`.

- [ ] **Step 1: Write the failing tests**
  - Each adapter: a listed issue with `comments: 3` gives `commentCount: 3` from
    `listOpenIssues()`. An issue without the field, and one with
    `comments: "3"`, have no `commentCount` key. `listIssuesSince()` never has
    the key, and `comments` stays `[]`.
  - Each adapter: `viewIssue()` with one normal comment and one whose account is
    `null` returns both. The second has author `""`.
  - Projection: `commentCount: 3` stays 3. An issue without it gives `null`.
  - Control-plane board: an issue with two stored comments gives
    `commentCount: 2` from `read()`.
- [ ] **Step 2: Run the four test files.** Run: `node --test` with their paths.
      Expected: the new tests fail.
- [ ] **Step 3: Implement.** Both hosts send the number as `comments` in the
      listing. Accept a non-negative safe integer only. Spread it next to
      `labelColors(raw.labels)`, and extend the comment about live-only fields.
      Read an author as `comment.author?.login ?? ""` (GitHub) and
      `comment.user?.login ?? ""` (Forgejo), in `viewIssue` only. Keep the empty
      text: a made-up name such as "unknown" is a valid account name, and other
      code compares authors with the trusted ones. In the control-plane board,
      set the count from `issue.comments.length`.
- [ ] **Step 4: Run the tests again, then `npm run check:types`.** Expected:
      pass. Add `commentCount: null` where a type check asks for it in fixtures.
- [ ] **Step 5: Commit** `feat(host): count comments in the issue listing`

### Task 2: Turn an issue into safe text

**Files:**

- Create: `src/web/issue-text.ts`, `src/web/issue-text.test.ts`,
  `src/web/issue-text-cache.ts`, `src/web/issue-text-cache.test.ts`
- Modify: `src/web/api-types.ts`

**Interfaces:**

- Produces, in `api-types.ts`:

```ts
export interface IssuePost {
  /** The host account name, or null when the account is gone. */
  readonly author: string | null;
  readonly at: string;
  readonly url: string | null;
  readonly blocks: readonly TextBlock[];
}
export interface IssueTextResponse {
  readonly schemaVersion: 1;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly hostName: "GitHub" | "Forgejo";
  readonly description: IssuePost;
  /** Oldest first. */
  readonly comments: readonly IssuePost[];
  readonly readAt: string | null;
  /** The host could not be read; this is an earlier answer. */
  readonly stale: boolean;
}
```

- Produces, in `issue-text.ts`: `withoutHtmlComments(source: string): string`,
  `type IssueText = { issue: Issue; readAt: string | null; stale: boolean }` and
  `issueTextResponse(text: IssueText, provider: HostProviderId): IssueTextResponse`.
- Produces, in `issue-text-cache.ts`:
  `createIssueTextCache(input: { host: Pick<Host, "viewIssue">; now: () => Date; warn: (message: string) => void }): { read(issue: number): Promise<IssueText> }`

- [ ] **Step 1: Write the failing tests for `withoutHtmlComments`**

````ts
for (const [name, source, expected] of [
  ["a marker", "<!-- patchmill:kernel-comment -->\n\nHi", "\n\nHi"],
  ["more than one line", "a <!-- x\ny --> b", "a  b"],
  ["a code span", "`<!-- a -->` <!-- b -->", "`<!-- a -->` "],
  [
    "a fence",
    "```html\n<!-- a -->\n```\n<!-- b -->c",
    "```html\n<!-- a -->\n```\nc",
  ],
  [
    "a fence in a list",
    "- x\n      ```\n      <!-- a -->\n      ```\n<!-- b -->z",
    "- x\n      ```\n      <!-- a -->\n      ```\nz",
  ],
  ["an open fence", "~~~\n<!-- a -->", "~~~\n<!-- a -->"],
  ["an open comment", "a <!-- open", "a <!-- open"],
  ["a single backtick", "it`s <!-- b -->x", "it`s x"],
  [
    "backticks in two paragraphs",
    "a ` b\n\n<!-- x -->\n\nc ` d",
    "a ` b\n\n\n\nc ` d",
  ],
] as const)
  test(`withoutHtmlComments: ${name}`, () =>
    assert.equal(withoutHtmlComments(source), expected));
````

Add tests for `issueTextResponse`: comments that arrive newest first come out
oldest first; author `""` gives `null`; `<script>` in a comment is text in a
`TextBlock`; `forgejo-tea` gives "Forgejo".

- [ ] **Step 2: Write the failing cache tests** with a fake host and clock:
  - Two readers at the same time cause one `viewIssue` call.
  - A read after 29 seconds makes no call. A read after 30 seconds makes one.
  - A failed call after a good one returns the old issue, its old `readAt` and
    `stale: true`. The next read tries again.
  - A failed first call rejects with "Could not read the issue from the host.",
    and `warn` gets a message without the error's own text.
  - After 51 different issues, the first is read again. At most 50 are kept.
- [ ] **Step 3: Run both files.** Expected: they fail.
- [ ] **Step 4: Implement.** Use this function. It was tried with the cases
      above and with 60 kB of unclosed comments, fences and backticks (at most
      about 50 ms):

```ts
const CODE_OR_COMMENT = /^[ \t]*(`{3,}|~{3,})[^\n]*|(`+)|<!--/gm;

/** Hosts hide HTML comments. Code keeps them. */
export function withoutHtmlComments(source: string): string {
  const next = new RegExp(CODE_OR_COMMENT);
  let out = "";
  let from = 0;
  for (let m; (m = next.exec(source)); ) {
    const after = next.lastIndex;
    const [, fence, ticks] = m;
    if (fence) {
      const close = new RegExp(
        `^[ \\t]*${fence[0]}{${fence.length},}[ \\t\\r]*$`,
        "gm",
      );
      close.lastIndex = after;
      if (!close.exec(source)) break;
      next.lastIndex = close.lastIndex;
    } else if (ticks) {
      const close = new RegExp(`(?<!\`)${ticks}(?!\`)`, "g");
      close.lastIndex = after;
      const end = close.exec(source);
      // A code span does not go past the end of its paragraph.
      if (end && !/\n[ \t]*\n/.test(source.slice(after, end.index)))
        next.lastIndex = close.lastIndex;
    } else {
      const end = source.indexOf("-->", after);
      if (end < 0) break;
      out += source.slice(from, m.index);
      from = end + 3;
      next.lastIndex = from;
    }
  }
  return out + source.slice(from);
}
```

- [ ] **Step 5: Run both files again.** Expected: pass.
- [ ] **Step 6: Commit** `feat(web): prepare issue text and comments`

### Task 3: The request

**Files:**

- Create: `src/web/samples/issue-texts.ts`
- Modify: `src/web/run-data.ts`, `src/web/api.ts`, `src/web/api-types.ts`,
  `src/web/file-run-data.ts`, `src/web/control-plane-board.ts`,
  `src/web/sample-data.ts`
- Test: `src/web/server-api.test.ts`, `src/web/file-run-data.test.ts`,
  `src/web/control-plane-board.test.ts`, `src/web/sample-data.test.ts`

**Interfaces:**

- Consumes: everything that Task 2 produces.
- Produces:
  `RunDataSource.issueText?(issue: number): Promise<IssueTextResponse | null>`.
  Null means that the page does not show this issue.
- Produces: `BoardState.issueText(issue: number): Promise<IssueText | null>`.
- Produces: the error code `"host_unavailable"` in `ApiError`.

- [ ] **Step 1: Write the failing tests**
  - API: 200 with the response; 404 for `null` and for a source without
    `issueText`; 400 for `/api/issues/0/text` and `/api/issues/x/text`; 502 with
    code `host_unavailable` and the message "Could not read the issue from the
    host." when the source throws, without the thrown text; 401 without the
    cookie; 405 for `POST`.
  - File source: an open issue; a closed issue with a retained run, whose text
    comes from `viewIssue`; an issue with the unsuitable role gives `null` and
    no `viewIssue` call; an unknown issue the same; a snapshot makes no
    `viewIssue` call.
  - Control-plane source: the stored text and comments, `readAt` equal to
    `store.syncedAt()`, `stale: false`, and a host whose `viewIssue` throws is
    never called.
  - Sample: every sample issue has a text, and its `commentCount` equals the
    number of comments.
- [ ] **Step 2: Run the four files.** Expected: they fail.
- [ ] **Step 3: Implement.** Match `/api/issues/<number>/text` in `apiResponse`
      with the number rule that is already there. Give the file board state a
      `createIssueTextCache`, and add `viewIssue` to its `Pick<Host, …>`. In
      `createFileRunDataSource`, find the issue as `documentFile` does, but with
      the options that `project` uses for a retained run and a live session.
      Return `null` when `observeIssue` returns `null`, before the text is read.
      The control-plane state reads `store.issue(number)`.
- [ ] **Step 4: Write the sample texts.** Issue 247: headings, a list, a code
      block, a wide table, a very long word and three comments. Issue 227: a
      description and no comment. One `needs-info` issue: the questions that
      triage asked, with the hidden marker. The rest: a short description. Use
      Markdown and `issueTextResponse`, so that the sample uses the real path.
- [ ] **Step 5: Verify.** Run the four files, then `npm test` and
      `npm run lint`. Expected: pass. Start `patchmill serve` from the checkout
      and read `/api/issues/432/text` in the browser. Expected: the text, one
      comment, and no `patchmill:kernel-comment`.
- [ ] **Step 6: Commit** `feat(web): serve issue text and comments`

---

## Part 2: Browser

### Task 4: Load and draw issue text

**Files:**

- Create: `web/issue-texts.js`, `web/issue-text.js`,
  `src/web/browser-issue-texts.test.ts`
- Modify: `web/api.js`, `src/web/assets.ts`

**Interfaces:**

- Consumes: `IssueTextResponse` from Task 2.
- Produces, in `web/api.js`:
  `issueText(number: number): Promise<IssueTextResponse>`
- Produces, in `web/issue-texts.js`:

```js
/** @typedef {{ status: "loading" | "ready" | "error", text: IssueTextResponse | null }} TextState */
/**
 * @param {{
 *   load: (issue: number) => Promise<IssueTextResponse>,
 *   changed: (issue: number) => void,
 *   visible: () => boolean,
 *   clock: { after(ms: number, fn: () => void): () => void },
 * }} input
 * @returns {{
 *   show(issues: readonly number[]): void,
 *   get(issue: number): TextState,
 *   retry(issue: number): void,
 *   visibilityChanged(): void,
 *   dispose(): void,
 * }}
 */
export function createIssueTexts(input) {}
```

- Produces, in `web/issue-text.js`:
  `renderIssueText(doc: Document, state: TextState): HTMLElement` and
  `issueButton(doc: Document, issue: IssueSummary, kind: "pill" | "link" | "icon"): HTMLButtonElement`

- [ ] **Step 1: Write the failing tests for `createIssueTexts`**
  - `show([1])` loads issue 1 once. `show([1])` again does not load.
  - `show([2])` before issue 1 answers: the late answer does not call `changed`,
    and `get(2)` still loads.
  - After 60 seconds, the shown issues load again. An equal answer, compared
    without `readAt`, does not call `changed`. A new comment does.
  - Hidden tab: no load after 60 seconds. When it is visible again, it loads at
    once if 60 seconds have passed.
  - A failed first load gives `error` and `text: null`. `retry` gives `loading`,
    then `ready`.
  - A failed later load keeps the text and gives `error`.
  - `show([])` and `dispose()` stop the timer.
- [ ] **Step 2: Run the file.** Expected: it fails.
- [ ] **Step 3: Implement `web/issue-texts.js`.** Keep only the shown issues.
- [ ] **Step 4: Implement `web/issue-text.js`.** Follow `issueText` in
      `docs/mockups/web/src/rich.js` and `peekButton` in `peek.js`, with these
      differences:
  - Draw blocks with `renderBlocks` from `web/dom.js`. There are no images.
  - The date has the time too, in the format of `web/issue.js` (medium date,
    short time, UTC, in a `time` element).
  - A post without an author shows "unknown".
  - Empty description: "No description". No comments: "No comments yet".
  - `loading`: "Loading the issue…". `error` without text: "Could not read the
    issue." and a **Try again** button with `data-action="retry-issue-text"`.
  - `stale`, or `error` with text: a line above the text, "Could not check for
    changes. Last read " and the time. Without `readAt`, leave out the second
    sentence.
  - The button has `data-action="issue-text"`, `data-issue-text="<number>"`,
    `data-key="issue-text:<number>"` and `aria-expanded="false"`. Its name is
    "Issue #432, 1 comment", or "Issue #432" when the count is `null`.
- [ ] **Step 5: Run the tests and `npm run check:types`.** Expected: pass.
- [ ] **Step 6: Commit** `feat(web): load and draw issue text`

### Task 5: The panel

**Files:**

- Create: `web/issue-panel.js`, `web/styles/issue-panel.css`,
  `scripts/check-web-panel.mjs`
- Modify: `web/app.js`, `web/board.js`, `web/board-rows.js`,
  `web/board-position.js`, `web/issue.js`, `web/latest.js`,
  `web/compact-header.js`, `web/index.html`, `web/styles/board.css`,
  `src/web/assets.ts`, `package.json`

**Interfaces:**

- Consumes: `createIssueTexts`, `renderIssueText`, `issueButton`.
- Produces, in `web/issue-panel.js`:

```js
/**
 * @param {HTMLElement} mount
 * @param {{
 *   texts: ReturnType<typeof createIssueTexts>["get"],
 *   onChange: () => void,
 *   resize: (change: () => void) => void,
 *   giveFocus: (button: HTMLElement | null) => void,
 * }} input
 * @returns {{
 *   issue(): number | null,
 *   toggle(issue: IssueSummary, onBoard: boolean): void,
 *   close(refocus?: boolean): void,
 *   update(issue?: IssueSummary): void,
 *   carry(): void,
 * }}
 */
export function createIssuePanel(mount, input) {}
```

`onChange` runs after the panel opens, changes or closes, and `app.js` then
calls `texts.show`. `update` draws the text again. `carry` marks the new buttons
and cards after a render.

- Produces, in `web/latest.js`: `keep(change: () => void): void`. It runs a
  change of the page width. A reader at the end stays at the end. For others,
  the first thread entry in view stays where it is.
- Produces, in `web/compact-header.js`:
  `giveFocus(preferred: HTMLElement | null): void`, which is `focusInView` with
  the current header buttons as the next choices.

- [ ] **Step 1: Write `scripts/check-web-panel.mjs`.** Copy the server and
      browser setup from `check-web-issue.mjs`, with a source that has
      `issueText`, a count of its calls, and switches to delay or fail it. Check
      at 1440×900 unless a line says otherwise:
  - A board load causes no text request.
  - From a card, from a line in Rows and from the issue page: a click opens the
    panel, with the title at once and the text after the delay. The focus is on
    the title. `aria-expanded` is true on that button only.
  - The same button, the close button and Escape each close it, and the focus is
    on the button. Enter on the button opens it again.
  - Another card's button changes the issue. Only one panel exists.
  - Escape with a document viewer, the name dialog or the waiting menu open
    closes only that. The second Escape closes the panel.
  - A move to another page closes the panel, and the focus is not taken.
  - A live update of the board and of the issue page: the panel, its scroll
    position, the focused link in it and the outline of the card stay.
  - A new comment while the reader is in the middle of the text: it appears, and
    the text in view does not move.
  - The issue moves to another column: the outline follows. The issue leaves the
    board: the panel stays, and after Escape, the next Tab does not move the
    page.
  - On the issue page at the latest message, open with the full header pinned:
    the reader is still at the latest message, also after closing. Halfway up,
    the first message in view moves by at most 2 px.
  - Open from the full header at the top, scroll 2000 px, press Escape, press
    Tab: the page moves by less than the window height.
  - Left and Right Arrow in the panel do not move the board.
  - The board's last column can be reached with the panel open, and the arrow
    buttons are correct after opening and closing.
  - A failed request shows the error. The board stays. **Try again** loads the
    text and keeps the focus in the panel.
  - 320, 390, 760, 1000 and 1440 px with issue text that has a wide table and a
    long word: no sideways overflow of the page. At 760 px and below, `#app` is
    `inert` while the panel is open, and never after it closes, also after a
    change of the window width.
  - No page exceptions.
- [ ] **Step 2: Run it.** Expected: it fails at the first button.
- [ ] **Step 3: Add the buttons.**
  - `renderHeader`: "pill", after the **Planning** label, or alone when there is
    no Planning group. The host links to Spec and Plan stay after it.
  - `card`: "link", the first in `.card-links`. The row now always shows.
  - `line`: "icon", in a new last column. On a narrow window it stays on the
    first row, as in the mockup.
  - Add `icon-issue` to `web/index.html`, with the shape from `peek.js`.
  - Add `data-issue-text` to `KEEP_FOCUS` in `web/board-position.js`, before
    `data-action`, so that an update restores the focus to the right card.
- [ ] **Step 4: Implement the panel** from `docs/mockups/web/src/peek.js`:
  - An `aside.issue-panel` after `#app`, with `aria-label="Issue #<number>"` and
    `z-index: 8`: above the compact header (5), below the top bar (10).
  - The link to the host says "View on GitHub" or "View on Forgejo" when the
    text is there, and "View on the host" before that. On the board, a button
    "Open issue page" leads to `#/issue/<number>`.
  - An update keeps the scroll position and the focused link. If that link is
    gone, the focus goes to the title.
  - Escape does nothing here when `event.defaultPrevented` or `isComposing` is
    true, a `dialog[open]` exists, or the waiting menu is open. The waiting menu
    closes itself on `document` first, so look at its state in the capture
    phase.
  - Remove `inert` from `#app` before the focus goes back.
- [ ] **Step 5: Connect it in `web/app.js`.** Keep this short; the file has more
      than 600 lines.
  - The action `issue-text` toggles the panel with the summary from the board or
    the issue. `retry-issue-text` retries.
  - `render()` calls `panel.carry()` after `replaceChildren`, and
    `panel.update(summary)` when the summary of its issue is in the new data.
  - `route()` closes the panel without a focus change, except when only the
    document in the address changed.
  - `resize` is `latest.keep` on the issue page. On the board, it only runs the
    change.
  - `boardKeyDirection` is not used for a key press inside the panel.
  - `visibilitychange` and `pagehide` call `texts.visibilityChanged()` and
    `texts.dispose()`.
  - `web/board-position.js` also updates the arrows from a `ResizeObserver` on
    the mount, because the panel changes the width without a window resize.
- [ ] **Step 6: Style it.** Move the rules from the mockup to
      `web/styles/issue-panel.css` and link it in `web/index.html`. Long words
      break. Code blocks and tables scroll inside the panel. The panel slides in
      only when the reader has no reduced motion preference.
- [ ] **Step 7: Add the script to `test:web`** after `check-web-issue.mjs`, and
      run `npm run test:web`. Expected: pass, with no change to the other
      scripts except where a card has one more link.
- [ ] **Step 8: Commit** `feat(web): read issues and comments in a side panel`

### Task 6: The issue page before the first run

**Files:**

- Modify: `web/issue.js`, `web/page.js`, `web/app.js`, `web/latest.js`,
  `web/styles/thread.css`, `src/web/api-types.ts`,
  `src/web/file-issue-detail.ts`, `src/web/sample-data.ts`
- Test: `scripts/check-web-panel.mjs`, `scripts/check-web-issue.mjs`,
  `scripts/check-issue-thread-layout.mjs`, `src/web/file-issue-detail.test.ts`

**Interfaces:**

- Consumes: `createIssueTexts`, `renderIssueText`, and `entryCount` from
  `web/latest.js`.
- Removes: `IssueDetail.body`.

- [ ] **Step 1: Add the failing checks** to `check-web-panel.mjs`:
  - An issue without entries shows the description and the comments, starts at
    the top, and causes one text request. An issue with entries shows neither
    and causes none.
  - The message box and **Start planning** work while the text is delayed.
  - A failed request shows the error and **Try again** in the thread area.
  - The reader scrolls 2000 px down in the text, and then the first entry
    arrives: the text is gone, and the page is at its end.
  - A draft and the focus in the message box stay when the text arrives.
  - With the panel open for the same issue, there is still one request.
- [ ] **Step 2: Run the script.** Expected: the new checks fail.
- [ ] **Step 3: Implement.** When `entryCount(detail)` is 0, `renderIssue` puts
      `renderIssueText` in the thread, in place of `.issue-body` and the "No run
      yet" block. The header already says "No run yet" and has the **Start
      planning** button. `app.js` calls `texts.show` with the issue of the panel
      and, without entries, the issue of the page. A changed text of the page
      causes a `render()`, which keeps the draft, the focus and the scroll
      position. In `latest.restore`, a visit whose total was 0 and is now more
      goes to the end, as when it opens.
- [ ] **Step 4: Remove `IssueDetail.body`** from the type, both sources, the
      fixtures and the `.issue-body` rules. In `check-web-issue.mjs`, the long
      text of issue 299 comes from `issueText`. In
      `check-issue-thread-layout.mjs`, the check that an attack in the
      description stays text now reads the new element. Keep that check: it is
      the proof that no HTML gets through.
- [ ] **Step 5: Verify.** Run `npm test`, `npm run lint`, `npm run test:web` and
      `node scripts/check-issue-thread-layout.mjs`. Expected: pass.
- [ ] **Step 6: Commit** `feat(web): show the issue before its first run`

### Task 7: Bring the mockup up to date

**Files:**

- Modify: `docs/mockups/web/src/*`, `docs/mockups/web/run-once-workflow.md`,
  `docs/mockups/web/run-once-workflow.html`

- [ ] **Step 1:** Answer `/api/issues/<number>/text` in `src/server.js`, from
      the sample issues.
- [ ] **Step 2:** Delete `peek.js`, `peek.css` and the parts of `board.js`,
      `board.css` and `issue.js` that the client now has. Queue keeps its small
      button and uses `issueButton`. Images stay in **Proposed**: replace the
      drawn text with image blocks after the client has drawn it, as
      `src/issue.js` does for messages.
- [ ] **Step 3:** In the `.md` file, move the panel from "Proposed changes" to
      "Now in the client".
- [ ] **Step 4:** Run `node docs/mockups/web/src/build.mjs` and open the page.
      Expected: the panel works in **Current** and **Proposed**, Queue and
      images only in **Proposed**, and there are no page exceptions.
- [ ] **Step 5: Commit** `docs(mockup): show the issue panel as current`

## Before each pull request

- [ ] Run `npm test`, `npm run lint`, `npm run skills:check`, `npm run test:web`
      and `node scripts/smoke-packed-artifact.mjs`.
- [ ] Pull request 2: run `patchmill serve` on this repository. Read issue 432
      from Columns, Rows and its own page, in both themes, on a desktop and a
      phone-sized window. Run `check-web-panel.mjs` once by hand in Firefox.
- [ ] Ask the maintainer before pushing and opening the pull request. Then run
      the `pr-review-loop` skill.
- [ ] `package.json` changes only in its scripts. If a dependency changes, also
      run the Nix build.
