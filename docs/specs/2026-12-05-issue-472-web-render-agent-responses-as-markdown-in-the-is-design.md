# Render agent responses as Markdown in the Web issue thread

Issue #472.

## Intent

Agents write their replies in Markdown. The Web issue page shows these replies
as raw text. Readers see `###`, `**`, `-` and backticks instead of headings,
bold text, lists and code. Long planning and review replies are hard to read
this way.

Success: an agent reply with headings, bold text, bullet lists and inline code
shows as formatted text in the issue thread. This is true for a recorded run and
for a live Web session, also while the reply streams in.

## Goals

- Render agent message text as Markdown in recorded threads
  (`src/web/pi-thread.ts`).
- Render agent message text as Markdown in live Web sessions
  (`src/web/session/web-session.ts`), for each streamed update and for the final
  message.
- Use the same safe parser as issue documents: `markdownBlocks` in
  `src/web/markdown-blocks.ts`.
- Give the new block kinds in thread messages (heading, code block, inline code,
  table) compact styles that fit the thread.

## Non-goals

- Markdown in maintainer messages. Maintainer messages (`role: "person"`) stay
  plain text. The maintainer decided this in the planning chat.
- Changes to Patchmill prompts (`kind: "prompt"`). They stay raw text in a
  collapsible `<pre>`.
- Changes to tool output, error entries, step rows or the issue body.
- Changes to the Markdown parser or to issue-document rendering.
- New Markdown features, for example nested lists, syntax highlighting, or
  heading levels other than the current single `h2`.
- Changes to the sample threads in `src/web/samples/threads.ts`.

## Anti-goals

- Raw HTML in an agent message that becomes markup or runs script.
- A link with a target other than `http:` or `https:` that becomes clickable.
- Any visible change to issue documents in the artifact viewer.
- A maintainer message that changes because it contains `*`, `-` or `#`, or a
  recorded maintainer message that loses its line breaks. Live maintainer
  messages are not under `.is-recorded` and already collapse line breaks today.
  This design does not change that.

## Current behavior

- `projectPiThread` in `src/web/pi-thread.ts` turns each assistant `text` block
  into a `message` event. The local `blocks(value)` helper wraps the full text
  in one `paragraph` with one `text` inline. User records become `prompt` events
  or `person` messages through the same helper.
- `createWebSession` in `src/web/session/web-session.ts` has a local
  `paragraph(value)` helper with the same shape. `assistantEntry` runs on each
  `text_delta` and at `message_end`, and uses the helper each time. Non-final
  calls change the entry in memory. `flushLater` sends the entry at most once
  each `STREAM_MS` (100 ms). `send` uses the helper for maintainer messages.
- `markdownBlocks(source)` returns `TextBlock[]`. Raw HTML stays text. Fenced
  code becomes a `code` block. Only `http:` and `https:` links become `link`
  inlines. `src/web/issue-documents.ts` uses it for document previews.
- The browser renders thread messages with `renderBlocks` in `web/dom.js`,
  inside `div.prose` (`web/thread.js`). `renderBlocks` builds elements with
  `createElement` and text nodes only. It never sets `innerHTML`. It renders
  every heading as `h2` and every code block as `pre`.
- `web/styles/thread.css` styles `.prose p`, lists, list markers and links. It
  has no styles for `h2`, `pre` or `table` inside `.prose`. A global `code` rule
  in `web/styles/base.css` already gives every `code` element the mono font,
  0.86em, a `--panel-2` background, a `--line-soft` border and padding. Issue
  documents use the separate `.md-body` styles in `web/styles/artifacts.css`.
- `.is-recorded .prose p` keeps line breaks with `white-space: pre-wrap`.
  Recorded maintainer messages need this rule.

## Design

### Server: agent text goes through `markdownBlocks`

- In `src/web/pi-thread.ts`, agent `message` events use
  `markdownBlocks(b.text)`. Maintainer `message` events keep the plain
  paragraph. Rename the local helper to `plainBlocks` so that its purpose is
  clear.
- In `src/web/session/web-session.ts`, agent entries get `markdownBlocks(text)`.
  See [Streaming](#streaming) for when the parse runs. `send` keeps
  `paragraph(text)` for maintainer messages.
- `markdownBlocks` can return an empty array for text that has only blank lines
  or thematic breaks. `pi-thread.ts` already skips empty text. In the live
  session, a final message with empty text for an existing stream now sets the
  blocks to `[]`, not to one empty paragraph. An agent message with no blocks
  shows an empty prose area. This is acceptable and needs no special case.

This is not an architecture change. Both modules keep their interfaces. The
`ThreadEvent` and `TextBlock` types in `src/web/api-types.ts` do not change. The
browser already renders every `TextBlock` kind. Domain modeling and codebase
design do not apply: no new module, seam, adapter or domain term.

### Streaming

The live session must not parse on each `text_delta`. A parse of the full text
on each delta makes the total work grow with the square of the reply length. The
planning review measured about 14 s of CPU for a 60 KB reply in 4-character
deltas, on the server event loop.

The parse runs at these points only:

- When the first delta creates the entry: parse the text so far.
- When the flush timer sends the entry: parse the latest accumulated text, put
  the blocks on the entry, then send it.
- At `message_end`: parse the final text, replace the entry and send it.

Thus a stream parses at most once each `STREAM_MS` plus once at the end. At
`message_end`, a stream that the final message does not finalise gets its last
parse and its pending flush is cancelled. Thus a pending timer never reads the
text of a later message. Between flushes, `snapshot()` shows the blocks from the
last parse. They are at most one flush interval old. This is acceptable: the
browser receives the same entries through the flush. The flush interval and the
size limits do not change.

Incomplete Markdown during streaming shows its intermediate form. For example,
an unclosed `**` shows as literal text, and an unclosed code fence shows the
rest of the text as code. The final message replaces it with the complete parse.
This is acceptable because each flush already replaces the whole entry.

### Browser: thread styles for the new block kinds

Frontend design applies. The change affects typography and spacing of
browser-visible thread messages. Add rules to `web/styles/thread.css`, scoped to
`.ev-msg .prose`, so that issue documents and other areas do not change:

- `h2`: the message font, 15px, weight 700, margin `12px 0 4px`. The first child
  has no top margin. A heading in a message must not look larger than the issue
  title.
- inline `code`: no new rule. The global `code` rule in `base.css` applies,
  border included, as it does elsewhere on the page.
- `pre`: `--font-mono`, 12.5px, `--bg-raise` background, `--line` border,
  `--r-m` radius, 8px 10px padding, margin `0 0 8px`, `overflow-x: auto`,
  `white-space: pre`, `overflow-wrap: normal`. Long lines scroll inside the
  block. The page does not scroll sideways.
- `table`: `display: block`, `max-width: 100%`, margin `0 0 8px`,
  `overflow-x: auto`, `overflow-wrap: normal`, `border-collapse: collapse`,
  13.5px. `th` and `td` have 4px 10px padding and a `--line` bottom border. `th`
  is `--dim` and weight 500.
- `strong` and `em` keep the browser defaults.

The mockup shows these styles in dark and light themes at desktop and mobile
widths. The existing design tokens apply. The repository design system has a
higher priority than generic frontend-design guidance. Thus the change adds no
new colors, fonts or motion.

`.is-recorded .prose p` stays. Agent paragraphs from `markdownBlocks` join their
lines with spaces, so the rule has no visible effect on them. Maintainer
messages still keep their line breaks.

### Safety

`markdownBlocks` keeps raw HTML as text. `renderBlocks` writes text nodes and
safe links only. These two facts together keep agent text inert. The design adds
no new rendering path and no `innerHTML`.

## Approaches

1. **Parse on the server with `markdownBlocks` (chosen).** It reuses the parser
   and types that issue documents use. The browser code stays the same. Tests
   can check the projected blocks directly.
2. **Send raw text and parse in the browser.** This needs a browser copy of the
   parser or a new message shape. It duplicates the safety rules. Rejected.
3. **Use a third-party Markdown library.** It adds a dependency and an HTML
   sanitizer to the trust boundary. Rejected. The existing parser covers the
   needed Markdown.

## Verification

- Unit tests in `src/web/pi-thread.test.ts`: an agent message with a heading,
  bold text, a bullet list and inline code projects to the expected blocks. Raw
  HTML in an agent message stays a text inline. A maintainer message with `**`
  and line breaks stays one plain paragraph.
- Unit tests in `src/web/session/web-session.test.ts`: streamed and final agent
  text project to Markdown blocks. A maintainer message sent through `send`
  stays one plain paragraph.
- Unit test in `src/web/session/web-session.test.ts`: between flushes the
  snapshot keeps the last parsed blocks. The flush sends blocks for the latest
  text.
- Real-browser check in `scripts/check-issue-thread-layout.mjs`. This check runs
  recorded run files through `projectPiThread` into the page. The assistant
  message of its finished-run fixture (issue 9) becomes Markdown with a heading,
  bold text, a list with inline code, a long code line, a wide table and the
  existing `<img onerror>` attack. The check asserts the `h2`, `strong`,
  `li code`, `pre` and `table` elements, no `img`, and no script effect. It
  already asserts no page overflow at 1440 and 390 px in both themes. With
  `CAPTURE_ISSUE_THREADS=1` it updates the `issue-thread-finished-*` reference
  screenshots, which serve as the visual evidence.
- Existing `src/web/markdown-blocks.test.ts` and `src/web/issue-documents*`
  tests pass unchanged. This shows that issue-document rendering is unchanged.
- Live sessions use the same `renderBlocks` and CSS. The unit tests cover their
  blocks. No separate live browser check is necessary.

| Acceptance criterion                                 | Verification                                           |
| ---------------------------------------------------- | ------------------------------------------------------ |
| Headings, bold, lists and inline code render as HTML | Unit tests on blocks; recorded-thread browser check    |
| Raw HTML does not execute or render as markup        | Unit tests on text inlines; browser check for no `img` |
| Issue-document rendering is unchanged                | Existing document tests; styles scoped to `.ev-msg`    |

## What is left to the builder

- The exact test texts and test names.
- The exact CSS property order and comments.

## Visual explanation

Agent text now goes through the same parser as issue documents. Maintainer text
and prompts keep their plain paths.

```mermaid
flowchart LR
    A[Pi assistant text] --> P[pi-thread.ts<br/>recorded run]
    A --> S[web-session.ts<br/>live stream + final]
    P --> M[markdownBlocks]
    S --> M
    M --> B["TextBlock[]<br/>heading, list, code, table"]
    U[Maintainer text] --> T[plain paragraph]
    B --> R[renderBlocks in web/dom.js<br/>text nodes only]
    T --> R
    R --> C[".ev-msg .prose<br/>new thread styles"]
```

```diff
 projectPiThread / assistantEntry
-  agent text   -> paragraph(text)
+  agent text   -> markdownBlocks(text)
   person text  -> paragraph(text)        (unchanged)
   prompt text  -> kind: "prompt"         (unchanged)
```

## Companion artifacts

- `docs/mockups/2026-12-05-issue-472-markdown-agent-messages.html`:
  [Full-page mockup](../mockups/2026-12-05-issue-472-markdown-agent-messages.html)

## Planning review

### Pass 1: initial review

- Scope: combined. Specification
  `docs/specs/2026-12-05-issue-472-web-render-agent-responses-as-markdown-in-the-is-design.md`
  and plan
  `docs/plans/2026-12-05-issue-472-web-render-agent-responses-as-markdown-in-the-is-plan.md`,
  with the mockup
  `docs/mockups/2026-12-05-issue-472-markdown-agent-messages.html`.
- Reviewer: canonical `reviewer` agent, model `claude-bridge/claude-opus-5-5`,
  thinking `high`. Base revision `4ef5be42ac0b36d8a27a8babe3562e7330c0be6f`.
- Reviewed body SHA-256: not captured for this pass. The planner did not hash
  the drafts before the review. The confirmation pass below has the hashes.
- Survey: the reviewer inspected `projectPiThread`, `createWebSession`
  (`assistantEntry`, `flushLater`, `onMessageEnd`), `markdownBlocks`,
  `renderBlocks`, `web/thread.js`, `web/styles/base.css`,
  `web/styles/thread.css`, the unit tests and both browser check scripts. It ran
  the existing unit tests (40 passed) and `markdownBlocks` on every expected
  value in the plan. It confirmed that the change is not architectural.
- Findings:
  - B1 (blocker): the planned inline-code background assertion could not fail,
    because the global `code` rule in `web/styles/base.css` already sets a
    background. **Accepted.** The spec documents the global rule and adds no
    inline-code rule. The mockup mirrors the global rule. The plan asserts the
    `h2` font size, the `pre` `overflow-x` and page overflow instead.
  - B2 (blocker): the spec said the live session parses at each flush, but
    `assistantEntry` runs on each `text_delta`. That makes the parse work
    quadratic. **Accepted.** The spec's Streaming section limits parses to entry
    creation, the flush timer and `message_end`. Plan Task 2 adds a refresh
    callback to `flushLater` and a test that pins the contract.
  - B3 (blocker): the visual check had no surface that shows Markdown agent
    messages. **Accepted.** Task 3 extends
    `scripts/check-issue-thread-layout.mjs` (recorded run files to DOM, 1440 and
    390 px, both themes) and updates the `issue-thread-finished-*` reference
    screenshots. `scripts/check-web-session.mjs` no longer changes.
  - S1 (suggestion): run `scripts/check-issue-thread-layout.mjs` in final
    verification. **Accepted** in Task 4.
  - S2 (suggestion): scope the `check-web-session.mjs` queries. **Rejected**:
    obsolete, because the plan no longer changes that script.
  - S3 (suggestion): live maintainer messages already collapse line breaks.
    **Accepted** in the spec's Anti-goals.
  - S4 (suggestion): an empty final text now gives `[]` blocks. **Accepted** in
    the spec's Design section.
- Inspection limits: no browser run; the mockup was read as source only.
- Outcome: `blocked`, then corrected for confirmation.

### Pass 2: scoped confirmation

- Scope: the corrections for B1, B2, B3, S1, S3 and S4, and their effects, in
  both documents and the mockup.
- Reviewer: canonical `reviewer` agent, model `claude-bridge/claude-opus-5-5`,
  thinking `high`, fresh context. Base revision
  `4ef5be42ac0b36d8a27a8babe3562e7330c0be6f`.
- Result: all corrections hold against the source. No blockers.
- Findings:
  - S-A (suggestion): the refresh closure reads `streamText` by content index. A
    stream that `message_end` does not finalise can keep a pending timer that
    reads a later message's text. **Accepted** after the confirmation: plan Task
    2 Step 3 and the spec's Streaming section now cancel such a flush at
    `message_end` after a last parse.
  - S-B (suggestion): the first failure in Task 3 Step 2 is the issue 9 overflow
    assertion, not the `h2` assertion. **Accepted** after the confirmation: the
    expected output now names both.
- Inspection limits: the planned code was not run; the reviewer read the source
  and ran `markdownBlocks` on the plan's inputs. The mockup was read as source
  only.
- The two accepted suggestions are small text edits made after the confirmation.
  They add no new scope and no new task.
- Final body SHA-256 of this specification:
  `220d2ad5058f88bae808231c3f7c098e547af535e6c8775324967edf41992b79`.
- Final body SHA-256 of the plan in the same scope:
  `ef146a9b97b211b097737242bade09605c589644aa4eb19f792e58c67d1eff60`.
- Outcome: `ready`.
