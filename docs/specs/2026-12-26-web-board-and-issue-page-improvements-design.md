# Improve the web board and the issue page (part 1)

Mockup: `docs/mockups/web/run-once-workflow.html` (choose **Proposed**)

Related issues:

- [#482](https://github.com/rochecompaan/patchmill/issues/482) asks for the
  collapsing issue header. This spec covers it.
- [#431](https://github.com/rochecompaan/patchmill/issues/431) asks for labels
  and the issue type on the issue page. This spec covers the labels only.

## Intent

The web board is hard to scan and hard to move around in. Labels are thin
outlines. The board is wider than most windows, and the only visible way to move
it sideways is a scrollbar that can be far down the page. There is one layout.

On the issue page, a reader must scroll to the end to see the latest message,
and the header stays on screen and takes about 28% of the window height.

After this change, labels have solid colours, the board is easy to move sideways
and has a second layout, and the issue page opens at the latest message under a
one-line header.

## Agreed scope

The maintainer agreed to these points while reviewing the mockup:

- Labels have a solid background in the colour that the host gives them.
- The board has more than one view. A small icon switch in the top bar changes
  the view. There are no stage tabs above the columns.
- **Columns** and **Rows** are in this part. **Queue** is agreed too, but it
  needs an order from the server. It joins the switch in a later part.
- The board can be moved sideways without first scrolling down.
- The issue page opens at the latest message.
- The issue header collapses to one line when the reader scrolls down.

## Goals

- A maintainer can tell labels apart by colour, as on the host.
- Every stage of the board can be reached with one visible control or one key.
- The latest message is on screen when an issue page opens.
- A live update never moves the page while the reader looks at older messages.

## Non-goals

These come later, each with its own spec:

- the Queue view;
- issue text and comments in a side panel;
- images in issue text, comments and messages;
- the model and thinking menu.

These are also out of scope: issue type badges (#430 and the rest of #431), and
new rules for which issues appear in the Blocked stage (#383).

## Anti-goals

- No framework, build step or new npm dependency.
- No change to how Patchmill chooses, starts or reports runs.
- No extra host requests. Label colours come from data that is already fetched.

## Current behavior

- `src/host/github-gh.ts` and `src/host/forgejo-tea.ts` reduce each host label
  to its name. The colour is lost, so the browser cannot show it.
- `src/web/board-projection.ts` gives each label a `tone`. `web/board.js` turns
  the tone into one of four outline styles.
- `web/styles/board.css` makes `.board` at least as tall as the window. When one
  column is taller than the window, the board grows with it, and the sideways
  scrollbar moves below the window.
- `web/app.js` rebuilds the page on every changed update. `render()` keeps the
  board's sideways position, the focused link and the issue page's scroll
  position. It follows new messages only when the reader is within 120 px of the
  end.
- The first render of an issue page leaves the page at the top.
- `.ihead` is sticky. An exception in `web/styles/issue.css` makes it scroll
  away when it holds a stop reason and the window is at most 900 px tall.

## Design

### Labels

**Server.** `Issue` gets an optional `labelColors` map from label name to
colour. Only `listOpenIssues` fills it, as it already does for
`openBlockerCount`. Issue sync, stored issues and agent prompts therefore do not
change. Both host adapters read the `color` field of each label in the response
that they already receive. They accept six hexadecimal digits with or without
`#`, and store the value as `#rrggbb` in lower case. They leave out any other
value.

In `src/web/api-types.ts`, `Label` becomes `{ name, color }`, where `color` is
`#rrggbb` or `null`. It replaces `tone`, which nothing else uses. The sample
data gets colours too.

**Browser.** One helper draws a label everywhere:

- The background is the label colour. A label without a colour uses a neutral
  solid background from the theme.
- The text is white when white has a contrast of at least 4.5:1 with the
  background, and black otherwise. One of the two always reaches 4.5:1.
- A thin border, mixed from the text colour, keeps very light labels visible in
  the light theme and very dark labels visible in the dark theme.
- The colours are set through `style.setProperty`. The content security policy
  allows this, but it blocks inline `style` attributes in HTML.

The full issue header shows the same labels in a row under the title. The row is
absent when the issue has no labels.

### View switch

- Two icon buttons, **Columns** and **Rows**, sit in the top bar before the
  theme switch. Each has a tooltip and an accessible name. `aria-pressed` marks
  the active one.
- The switch shows only on the board route.
- The browser remembers the choice in local storage under
  `patchmill-board-view`. Without a valid saved value, the board opens in
  Columns. If storage is unavailable, the choice lasts until the page closes.
- A change of view uses the board data that is already loaded. It does not send
  a request.
- The top bar must not overflow at 320 px. At 640 px and below, the name button
  shows only the initials. Its accessible name still contains the full name.

### Columns view

- The board is exactly as tall as the window below the top bar, with a minimum
  of 320 px. Each column scrolls its own cards, and its heading stays in place.
  The sideways scrollbar is therefore always at the bottom of the window.
- An arrow button at the left and right edge moves the board by the number of
  whole columns in view, less one, and by at least one column. A button is
  hidden when there is nothing more on its side.
- The Left and Right Arrow keys do the same. They do nothing special when a
  modifier key is held, when focus is in a text field, or when a dialog or the
  waiting menu is open.
- Movement from the buttons and keys is smooth. It is instant when the reader
  prefers reduced motion. Restoring a position after an update is always
  instant, so `.board` must not get `scroll-behavior: smooth` in CSS.

### Rows view

- There is one section for each stage, in the same order and with the same names
  as the columns. The stage name, count and description are on the left, and the
  issues are on the right. On a narrow window, they are stacked.
- Each issue takes one line: number, title, a short note, labels, run markers
  and pull requests. The note is the blocked reason, or else the current step.
  The coloured marks for live, waiting and blocked match the cards.
- The title links to the issue page. Spec and Plan links are not on the line.
  They stay on the cards and the issue page.
- A stage shows its first six issues. **Show N more** shows the rest, and **Show
  fewer** hides them again.
- An empty stage shows its heading and "Nothing here".
- The page scrolls as one document. There is no sideways scroll.

Columns and Rows use one shared list of stages, so that they cannot differ.

### Board position

- A board update keeps the sideways position, each column's scroll position, the
  page scroll position, the opened stages and the focused control. This applies
  to both views.
- When the reader comes back from an issue, the board returns to the position it
  had in that view. Without this, the issue page's scroll position would carry
  over to the board.
- These positions live in memory. A page reload starts at the beginning.

### Latest message

- When the reader opens an issue that has thread or Web session entries, the
  page starts at the end. It does this once for each visit, on the first render
  that has data. An issue without entries starts at the top.
- "Visit" means a navigation to an issue from the board, from another issue or
  from a direct link. A reload of data, a retry after an error, or a change of
  only the `artifact` part of the address is not a new visit.
- Fonts can load after the first render and change the page height. The page
  goes to the end once more when fonts are ready, unless the reader has already
  scrolled.
- The current rule for updates stays. Within 120 px of the end, the page follows
  new messages. Further up, it does not move.
- Opening or closing a tool step never moves the page.
- When the reader is more than 120 px from the end, a button floats above the
  message box. It says **Latest ↓**, or **N new ↓** when entries arrived since
  the reader was last at the end. It takes no space in the layout. It scrolls to
  the end, smoothly unless the reader prefers reduced motion.
- N counts top-level thread and Web session entries. Text that is added to an
  existing entry does not count. When a Web session ends and its entries move to
  the run record, the total can fall. The count then starts again from zero.

### Issue header

- The full header is no longer sticky. It scrolls away as normal content, so no
  height changes and the thread never jumps.
- When the bottom of the full header passes under the top bar, a compact header
  appears below the top bar. It is an overlay of about 46 px and takes no space
  in the layout.
- The compact header is one line: a button to show the full header, the issue
  number, the title with an ellipsis, the current phase, the status, and a copy
  of the main button, such as **Pause**. On a narrow window, the phase and the
  status text are hidden, but the status dot stays.
- The button to show the full header pins it below the top bar. A pinned header
  has a button to collapse it. Both have a correct `aria-expanded` value. The
  pin lasts for the visit and survives live updates.
- A pinned header that is taller than 60% of the window scrolls inside itself,
  so it cannot cover the message box. When a long draft or a notice makes the
  message box higher, the pinned header becomes shorter. The thread stays still.
- The exception for stop reasons in `web/styles/issue.css` is removed, because
  the header now always scrolls away.

**Difference from #482.** That issue suggests that any upward scroll expands the
header. Here, the full header returns at the top of the page or with the button.
A header that opens on every small upward scroll would cover the messages that
the reader is going back to.

**Keyboard and screen readers.**

- A hidden compact header is `inert`. If it held the focus, the focus moves to
  the matching control in the full header.
- The full header keeps the only `h1`. The compact title is not a heading.
- After a live update, focus returns to the same copy of the main button, not to
  the first button with the same action. `web/view-state.js` must tell the two
  apart.
- Focused items must not hide behind the bars, so links and buttons in the
  thread and the full header have a scroll margin for the top bar and the
  compact or pinned header. A scroll padding on the page does not work: it also
  moves the page when the focus goes to a control in the bars.

## Approaches

**Label colours.** We considered fixed colours in the browser for Patchmill's
own labels. This needs no server change, but every other label would stay grey,
and the colours would differ from the host. We also considered a separate
request for the label list. The issue listing already holds the colours, so an
extra request has no benefit.

**Header.** We considered a header that shrinks in place. Its height change
moves the thread while the reader scrolls. An overlay avoids this.

**Finding later stages.** An earlier mockup had a strip of stage names above the
columns. The maintainer found it not useful, so it is gone.

## Errors and edge cases

- A host that sends no colour, or a bad one, gives a neutral solid label. The
  board still loads.
- A closed issue that stays on the board because of a review has no labels, as
  now.
- When two label names differ only in case, each keeps its own colour.
- If the issue page fails to load and a retry works, the page opens at the end.
- `web/` files are served from a fixed list. Every new browser file must be
  added to `publicFiles` in `src/web/assets.ts`.

## Verification

Automated tests, for behavior that can break:

- Both host adapters: a colour with `#`, without `#`, missing and invalid. The
  colours appear in `listOpenIssues` and not in `listIssuesSince`.
- Board projection: a label with a colour and one without.
- Text colour: white on dark, black on light, and the values around the limit.
- The saved view: valid, unknown and unavailable storage.
- The new-entry count: new entries, longer text in one entry, and a falling
  total.

Browser checks. Extend the scripts that `npm run test:web` runs:

- `check-serve-layout.mjs`: both views at 320, 390 and 1440 px; no page
  overflow; the arrow buttons and keys; the last column can be reached; an
  update keeps every position; the board position after a visit to an issue.
- `check-web-session.mjs`: the page opens at the end; it stays still for a
  reader further up, and the button counts; the compact header, its pin and its
  focus; the stop reason with the new header.

Also run `check-real-board.mjs` and `check-issue-thread-layout.mjs` by hand.
They are not part of `npm run test:web`, and both check scroll positions.

Look at both themes on a desktop and a phone-sized window. Then run `npm test`
and `npm run lint`.

After the client changes, rebuild the mockup with
`node docs/mockups/web/src/build.mjs`. Remove the parts of its **Proposed**
version that are now in the real client.

## Delivery

Three pull requests, in this order. Each is useful alone, but the Rows view uses
the label helper from the first one:

1. **Labels:** the host adapters, the API type, the board and the issue header.
2. **Board:** the view switch, Columns, Rows and the board position.
3. **Issue page:** the latest message and the header. This closes #482.

## What is left to the builder

- The names and split of new browser files. `web/app.js` already has more than
  600 lines, so new behavior belongs in its own files.
- Exact sizes, spacing and icons. Follow the mockup.

These details were not discussed with the maintainer. They are proposals: the
120 px limit for the button (the mockup uses 240 px), the return to the earlier
board position, the thin label border, the 60% limit for a pinned header, and
the three pull requests.
