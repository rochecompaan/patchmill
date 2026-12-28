# Read an issue's text and comments in the web board

Mockup: `docs/mockups/web/run-once-workflow.html` (choose **Proposed**)

Related issue: [#432](https://github.com/rochecompaan/patchmill/issues/432) asks
for comments on the issue page. This spec covers it, with one difference that is
described below.

## Intent

A maintainer who wants to know what an issue says must leave the web board and
open the host. The board shows only the title. The issue page shows the
description as raw Markdown, and it never shows comments. The questions that
triage asks on a `needs-info` issue are therefore not visible.

After this change, the maintainer can read the description and all comments of
an issue in a side panel, from the board and from the issue page.

## Agreed scope

The maintainer agreed to these points while reviewing the mockup:

- A side panel shows the issue text and the comments.
- On the issue page, an **Issue** button opens the panel. It is the first in the
  **Planning** row, before Spec and Plan, so that all references are together.
- On a board card, **Issue** is the first link in the bottom row. Rows has a
  small button at the end of each line.
- After a run or a Web session has entries, the issue text is not repeated above
  the messages. Before that, the page shows the issue itself.

## Goals

- A maintainer can read the whole discussion without leaving the board.
- The board stays visible and usable next to the panel on a wide window.
- A failure to read comments never hides the board, the thread or the message
  box.

## Non-goals

- Images. They come in the next part. Until then, a Markdown image shows its
  alternative text, as now, and **View on GitHub** leads to the picture.
- The Queue view, and the model and thinking menu.
- To write, edit or delete comments, or to show reactions.
- Comments on pull requests.

## Anti-goals

- No framework, build step or new npm dependency.
- No host request for each card. The board must not become slower.
- No HTML from an issue or a comment reaches the page as HTML.

## Current behavior

- `listOpenIssues` in both host adapters returns the issue text but no comments.
  The web server calls it at most once a minute.
- `viewIssue(n)` in both adapters returns one issue with its comments.
- With the control plane, the local database already has all comments. The web
  board does not use them.
- `IssueDetail.body` is the raw description. `web/issue.js` puts it above the
  thread as plain text. It is empty for a closed issue.
- `markdownBlocks` turns Markdown into safe data blocks. It shows raw HTML as
  text, so the hidden marker `<!-- patchmill:kernel-comment -->` would be
  visible in triage comments.

## Design

### Server

**Request.** `GET /api/issues/<number>/text` returns the title, address, author,
date and description of the issue, and its comments, oldest first. Each comment
has the author's host account name, the date, the address and the text. The
description and the comments are sent as `TextBlock` data, never as HTML. The
route has the same access rules as the other `/api/` routes.

**Which issues.** The request answers for the issues that the issue page can
show, including closed issues with a retained run. It answers 404 for all
others.

**Source.**

- With the control plane, the text comes from the local database. There is no
  host request.
- Without it, the server calls `viewIssue` when a reader asks. It keeps the
  answer for 30 seconds and shares one running request between readers. The
  cache holds a limited number of issues.
- `--sample` has its own sample text and comments.

**Failure.** If the host cannot be read, the server returns the last good answer
with its time, marked as out of date. If there is no such answer, it returns an
error with a plain message. It never puts command output in the response.

**Comment count.** `IssueSummary` gets `commentCount`, a number or `null`. Both
hosts already send it in the open issue listing, so it needs no extra request.
Only `listOpenIssues` fills it, as it does for `labelColors`. With the control
plane, the count comes from the database.

**HTML comments.** Text between `<!--` and `-->` is removed from descriptions
and comments before they are parsed. Text inside code stays. This applies to the
new request only, not to messages from the agent.

### Opening the panel

- **Issue page:** the **Issue** button is the first in the **Planning** row of
  the full header. If the issue has no planning documents, the button stands
  alone, without the word "Planning".
- **Columns:** **Issue** is the first link in the bottom row of each card.
- **Rows:** a small button at the end of each line.
- Each button shows the comment count when it is more than zero. Its accessible
  name has the issue number and the count, for example "Issue #432, 1 comment".
  `aria-expanded` tells whether its panel is open.

The issue page opens at the latest message, with the one-line header. The
**Issue** button is then out of view, like Spec and Plan. The reader reaches all
of them with the button that shows the full header.

### The panel

- It slides in from the right, below the top bar. It is up to 480 px wide.
- From 1100 px, the page makes room for the panel, so it covers no messages or
  cards. Every column can still be reached. The open issue is outlined on the
  board.
- Between 760 and 1100 px, the panel lies over the right side of the page. The
  rest of the page stays usable.
- At 760 px and below, the panel takes the full width. The page behind it is
  `inert`.
- The top of the panel has the issue number, **View on GitHub** or **View on
  Forgejo**, a close button, the title and the labels. On the board, it also has
  a button that opens the issue page.
- Below, the description comes first, then the number of comments, then each
  comment with its author and date. An issue without comments says "No comments
  yet". An issue without a description says "No description".
- The panel scrolls by itself.

**Open and close.** The same button, the close button and Escape close the
panel. Another issue's button changes the panel to that issue. A move to another
page closes it. Escape closes only the topmost thing: a document viewer or the
waiting menu closes first.

**Focus.** When the panel opens, the focus goes to its title. When it closes,
the focus returns to the button that opened it, without a scroll. If that button
is out of view, the page must not jump on the next Tab key. The rules for this
are already in `web/compact-header.js`.

### Loading and updates

- The title and labels show at once, from data that the page has. The rest shows
  a loading line, then the text.
- If the request fails, the panel shows an error and **Try again**. The rest of
  the page is not affected.
- If the answer is out of date, a line says so and gives its time.
- While the panel is open and the browser tab is visible, it asks again every 60
  seconds. New comments then appear without a reload. The scroll position and
  the focus stay where they are. If nothing changed, nothing is redrawn.
- The panel is outside `#app`, so a live update of the page does not close it or
  move it.
- An answer for an issue that is no longer open in the panel is ignored.

### The issue page before the first run

When the issue has no thread and no Web session entries, the page shows the
description and the comments in place of the raw text. It uses the same request
and the same drawing code as the panel. Loading and errors work the same way.
**Start planning** and the message box do not wait for it.

When the first entry arrives, the text goes away and the thread takes its place.
The **Issue** button still opens it. `IssueDetail.body` is then not used any
more and is removed.

**Difference from #432.** That issue asks for the comments on the issue page
below the description. This is so before the first run. After that, they are in
the panel. #432 also asks for a clear separation between host comments and the
agent conversation, and the panel gives that.

## Approaches

**Send comments with the issue detail.** The issue page already receives live
updates, so comments could be part of them. This needs a host request for each
open issue page, even when nobody reads the comments, and it does not work on
the board. A request when the reader asks is simpler and cheaper.

**Fetch all comments with the board.** The hosts can list all comments of a
repository. For a large repository, that is a lot of data every minute.

**Use the document viewer.** Spec and Plan open in a large dialog. A dialog
hides the board and the messages, and the reader wants to compare them with the
issue.

## Errors and edge cases

- A closed issue that is still on the board because of a review has no text in
  the listing. The new request reads it from the host.
- A deleted host account can have no author. The panel shows "unknown".
- A very long line or a wide table scrolls or wraps inside the panel. The page
  does not get a sideways scrollbar.
- Links from issues and comments follow the same safety rules as links in
  messages.
- Every new browser file must be added to `publicFiles` in `src/web/assets.ts`.

## Verification

Automated tests, for behavior that can break:

- Both host adapters: the comment count appears in `listOpenIssues`, and not in
  `listIssuesSince`. A missing author does not cause a failure.
- The request: comments in order, an unknown issue, a bad number, a hidden
  issue, and a closed issue with a run.
- The cache: one host request for two readers, a new request after 30 seconds,
  an old answer after a failure, and an error without an old answer.
- The control plane source makes no host request.
- HTML comments: removed from text, kept in code, and an unclosed one.

Browser checks, in a new script that `npm run test:web` runs:

- open, change and close the panel from Columns, Rows and the issue page, with
  the mouse and the keyboard;
- focus after closing, also when the button is out of view;
- a live update and a new comment while the reader is in the middle of the text;
- an error, then **Try again**;
- the issue page before the first run, and the change to the first message;
- widths of 320, 390, 760, 1000 and 1440 px, without page overflow.

Try it by hand on this repository in both themes, and in Firefox. Then run
`npm test` and `npm run lint`. After the client changes, rebuild the mockup and
remove the parts of **Proposed** that are now in the real client.

## Delivery

Two pull requests, in this order:

1. **Server:** the request, its sources and cache, and the comment count.
2. **Browser:** the buttons, the panel and the issue page before the first run.
   This closes #432.

## What is left to the builder

- The names and split of new files. `web/app.js` has more than 600 lines, so the
  panel belongs in its own files.
- Exact sizes, spacing and icons. Follow the mockup.

These details were not discussed with the maintainer. They are proposals: the 30
second cache, the 60 second refresh, the full width at 760 px, the note for an
answer that is out of date, and the two pull requests.
