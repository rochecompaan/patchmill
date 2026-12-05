# Render agent responses as Markdown in the issue thread: implementation plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent messages in recorded threads and in live Web sessions render as
Markdown. Maintainer messages and Patchmill prompts stay plain text.

**Architecture:** The server projects agent text through the existing safe
parser `markdownBlocks` (`src/web/markdown-blocks.ts`) instead of one plain
paragraph. This happens in `projectPiThread` (`src/web/pi-thread.ts`) and in
`assistantEntry` (`src/web/session/web-session.ts`). The browser already renders
every `TextBlock` kind with `renderBlocks` (`web/dom.js`). New CSS in
`web/styles/thread.css`, scoped to `.ev-msg .prose`, styles headings, code
blocks and tables. Inline code keeps the global `code` rule.

**Tech Stack:** TypeScript on Node (`node --test`), plain browser JavaScript and
CSS, headless Chromium checks in `scripts/`.

**Spec:**
[`docs/specs/2026-12-05-issue-472-web-render-agent-responses-as-markdown-in-the-is-design.md`](../specs/2026-12-05-issue-472-web-render-agent-responses-as-markdown-in-the-is-design.md)

**Inputs:**

- The spec above.
- Mockup:
  [`docs/mockups/2026-12-05-issue-472-markdown-agent-messages.html`](../mockups/2026-12-05-issue-472-markdown-agent-messages.html).
  Its CSS block between `New in issue #472` and `end of new rules` is the target
  CSS.
- The spec's `Visual explanation` section (inline Mermaid and diff).

## Global Constraints

- Agent text uses `markdownBlocks(text)`. Do not change `markdownBlocks`,
  `markdownTitle` or `markdownLinks`.
- Maintainer messages (`role: "person"`) stay one plain `paragraph` with one
  `text` inline that holds the full text, line breaks included.
- Patchmill prompts stay `kind: "prompt"` with raw text.
- No change to `src/web/api-types.ts`, `web/dom.js`, `web/thread.js` or
  `web/styles/artifacts.css`.
- New CSS selectors start with `.ev-msg .prose`. Use only existing design tokens
  (`--font-mono`, `--bg-raise`, `--line`, `--dim`, `--r-m`).
- The live session parses agent text only when an entry is created, when the
  flush timer sends it, and at `message_end`. Never on each `text_delta`.
- Keep `.is-recorded .prose p { white-space: pre-wrap; }`.
- No `innerHTML` and no new rendering path.

## Review Focus

1. Raw HTML in agent text, for example `<img src=x onerror=alert(1)>`, must stay
   text in the browser. Tasks 1 and 3 pin this.
2. A maintainer message with `**`, `-` or `#` and line breaks must stay
   unchanged. Tasks 1 and 2 pin this.
3. A streamed reply with incomplete Markdown, for example an unclosed `**`, must
   show as text and become formatted at the final message. A long reply must not
   parse on each delta. Task 2 pins both.
4. A long code line or a wide table on a phone must scroll inside its block, not
   the page. Task 3's 390 px overflow assertion pins this.
5. Issue documents in the artifact viewer must not change. The scoped CSS and
   the unchanged `markdown-blocks` and `issue-documents` tests cover this.

---

### Task 1: Agent Markdown in recorded threads

**Files:**

- Modify: `src/web/pi-thread.ts`
- Test: `src/web/pi-thread.test.ts`

**Interfaces:**

- Consumes: `markdownBlocks(source: string): readonly TextBlock[]` from
  `src/web/markdown-blocks.ts`.
- Produces: no new export. `projectPiThread` keeps its signature.

- [ ] **Step 1: Write the failing tests** in `src/web/pi-thread.test.ts`. Use
      the existing `header`, `message` and `project` helpers.

```ts
test("agent Markdown becomes formatted blocks", () => {
  const [event] = project([
    header,
    message("a", {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "### Plan\n**Problems:**\n- one `10.0.2.2`\n- two",
        },
      ],
    }),
  ]);
  assert.equal(event?.kind, "message");
  if (event?.kind === "message")
    assert.deepEqual(event.blocks, [
      { kind: "heading", content: [{ kind: "text", text: "Plan" }] },
      { kind: "paragraph", content: [{ kind: "strong", text: "Problems:" }] },
      {
        kind: "list",
        ordered: false,
        items: [
          [
            { kind: "text", text: "one " },
            { kind: "code", text: "10.0.2.2" },
          ],
          [{ kind: "text", text: "two" }],
        ],
      },
    ]);
});

test("raw HTML in an agent message stays text", () => {
  const [event] = project([
    header,
    message("a", {
      role: "assistant",
      content: [{ type: "text", text: "<img src=x onerror=alert(1)>" }],
    }),
  ]);
  if (event?.kind === "message")
    assert.deepEqual(event.blocks, [
      {
        kind: "paragraph",
        content: [{ kind: "text", text: "<img src=x onerror=alert(1)>" }],
      },
    ]);
  else assert.fail("expected a message event");
});

test("a maintainer message stays plain text", () => {
  const [event] = project([
    header,
    message("u", { role: "user", content: "Line one\n**not bold**\n- no" }),
  ]);
  assert.equal(event?.kind === "message" && event.role, "person");
  if (event?.kind === "message")
    assert.deepEqual(event.blocks, [
      {
        kind: "paragraph",
        content: [{ kind: "text", text: "Line one\n**not bold**\n- no" }],
      },
    ]);
});
```

- [ ] **Step 2: Run the tests and make sure the first one fails**

Run: `node --test src/web/pi-thread.test.ts` Expected: FAIL in "agent Markdown
becomes formatted blocks" (the blocks are one plain paragraph). The other two
new tests pass already. They guard the parts that must not change.

- [ ] **Step 3: Implement.** In `src/web/pi-thread.ts`, import `markdownBlocks`
      from `./markdown-blocks.ts`. Rename the local `blocks` helper to
      `plainBlocks` and keep it for the maintainer branch. Use
      `markdownBlocks(b.text)` for the agent `message` event.

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `node --test src/web/pi-thread.test.ts` Expected: PASS, including the
existing "text before a failure stays before the error event" test.

- [ ] **Step 5: Commit**

```bash
git add src/web/pi-thread.ts src/web/pi-thread.test.ts
git commit -m "feat(web): render agent messages as Markdown in recorded threads"
```

### Task 2: Agent Markdown in live Web sessions

**Files:**

- Modify: `src/web/session/web-session.ts`
- Test: `src/web/session/web-session.test.ts`

**Interfaces:**

- Consumes: `markdownBlocks` from `../markdown-blocks.ts`.
- Produces: no new export. `createWebSession` keeps its signature. The internal
  `flushLater` gains an optional second parameter (below).

- [ ] **Step 1: Write the failing tests** in
      `src/web/session/web-session.test.ts`. Copy the local `delta` helper from
      "streamed text becomes one agent entry, replaced at message_end". Use
      `setup()`, `s.flush()`, `s.last()` and `s.changes`.

Test `"streamed and final agent text render as Markdown"`:

1. Emit `agent_start`. Call `delta(0, "## Head")`. Assert `s.last().blocks`
   deep-equals
   `[{ kind: "heading", content: [{ kind: "text", text: "Head" }] }]`.
2. Call `delta(0, "\n**bo")`. Do not flush. Assert `s.last().blocks` still
   deep-equals the step 1 value. Between flushes the snapshot keeps the last
   parse (spec, Streaming).
3. Call `s.flush()`. Let `heading` be the step 1 heading block. Assert that
   `s.changes.at(-1)` has `kind: "session-entries"` and that its first entry's
   `blocks` deep-equal
   `[heading, { kind: "paragraph", content: [{ kind: "text", text: "**bo" }] }]`.
   Assert `s.last().blocks` deep-equals the same value.
4. Emit `message_end` with
   `{ role: "assistant", content: [{ type: "text", text: "## Head\n**bold** done" }] }`.
   Assert `s.entries().length` is 1 and `s.last().blocks` deep-equals
   `[heading, { kind: "paragraph", content: [{ kind: "strong", text: "bold" }, { kind: "text", text: " done" }] }]`.

Test `"a sent maintainer message stays plain text"`: call
`s.session.send({ ...ann, text: "a\n**b**" })`, `await tick()`, and assert
`s.last().blocks` deep-equals
`[{ kind: "paragraph", content: [{ kind: "text", text: "a\n**b**" }] }]`.

- [ ] **Step 2: Run the tests and make sure the Markdown test fails**

Run: `node --test src/web/session/web-session.test.ts` Expected: FAIL in
"streamed and final agent text render as Markdown" at step 1 (one plain
paragraph `"## Head"`). The maintainer test passes already.

- [ ] **Step 3: Implement** in `src/web/session/web-session.ts`:
  - Import `markdownBlocks` from `../markdown-blocks.ts`.
  - Change `flushLater(entryId: string)` to
    `flushLater(entryId: string, refresh?: () => Partial<Entry>)`. When the
    timer fires and `refresh` is present, apply the patch with
    `replace(entryId, refresh(), false)` before `emitEntries`. The first
    scheduled `refresh` wins, so it must read the latest text when it runs.
  - In `assistantEntry(index, value, final)`:
    - New entry: `blocks: markdownBlocks(value)`, as now with `add`.
    - Existing entry, `final` true:
      `replace(existing, { blocks: markdownBlocks(value) }, true)`, then
      `cancelFlush(existing)`.
    - Existing entry, `final` false: do not parse and do not `replace`. Call
      `flushLater(existing, () => ({ blocks: markdownBlocks(streamText.get(index) ?? value) }))`.
  - In `onMessageEnd`, before `streams.clear()`, handle each stream that the
    final message did not finalise (for example a failed reply with empty
    content). If it has a pending flush, apply
    `{ blocks: markdownBlocks(streamText.get(index) ?? "") }` with `replace`,
    emit it, and `cancelFlush` it. A pending timer must not read the text of a
    later message that reuses the same content index.
  - Keep `paragraph` for `send` only.

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `node --test src/web/session/web-session.test.ts` Expected: PASS, including
the existing single-paragraph assertions for `"Hello."` and `"Partial"` and the
existing flush-count assertions.

- [ ] **Step 5: Commit**

```bash
git add src/web/session/web-session.ts src/web/session/web-session.test.ts
git commit -m "feat(web): render streamed agent messages as Markdown"
```

### Task 3: Thread styles and the recorded-thread browser check

**Files:**

- Modify: `web/styles/thread.css` (after the `.prose a` rule)
- Modify: `scripts/check-issue-thread-layout.mjs`
- Update:
  `docs/screenshots/issue-thread-finished-{desktop,mobile}-{dark,light}.png`

**Interfaces:**

- Consumes: the Task 1 projection. The check writes recorded run files, so the
  page shows what `projectPiThread` produces.
- Produces: CSS rules for `.ev-msg .prose h2`, `.ev-msg .prose h2:first-child`,
  `.ev-msg .prose pre`, `.ev-msg .prose table`, `th` and `td`.

- [ ] **Step 1: Extend the browser check** in
      `scripts/check-issue-thread-layout.mjs`.
  - In the first `f.attempt` (issue 9), replace the assistant text
    `"I inspected the run files. " + attack` with a constant `markdown`:

    ````js
    const markdown = [
      "## Findings",
      "**Problems:**",
      "- uses `10.0.2.2`",
      "",
      "```sh",
      "echo " + "long-argument-".repeat(20),
      "```",
      "",
      "| Step | Network | Result |",
      "|---|---|---|",
      "| Upload log | Proxy on | " + "x".repeat(120) + " |",
      "",
      "I inspected the run files. " + attack,
    ].join("\n");
    ````

  - In the `number === 9` branch of the width/theme loop, add assertions on
    `const m = ".ev-msg.agent .prose"`:
    - `${m} h2` text is `"Findings"`.
    - `${m} strong` text is `"Problems:"`.
    - `${m} li code` text is `"10.0.2.2"`.
    - `${m} pre` and `${m} table` exist.
    - `document.querySelector(".thread img")` is `null`, and the last `${m} p`
      text ends with `attack`.
    - `getComputedStyle(${m} h2).fontSize` is `"15px"`.
    - `getComputedStyle(${m} pre).overflowX` is `"auto"`.
  - The loop already asserts `scrollWidth <= innerWidth` at 1440 and 390 px in
    both themes, and `window.issueHtmlExecuted` stays false.

- [ ] **Step 2: Run the check and make sure it fails**

Run:
`CHROMIUM=$(command -v chromium) node scripts/check-issue-thread-layout.mjs`
Expected: FAIL at a `…/9 overflow` assertion (1440 or 390 px, from the long
`pre` line) or at the `h2` font-size assertion. The element and inert-HTML
assertions pass already because Task 1 is in place.

- [ ] **Step 3: Add the CSS.** Copy the rules between `New in issue #472` and
      `end of new rules` from the mockup into `web/styles/thread.css`, after
      `.prose a`. Do not copy the mockup's other rules. Do not add a `code`
      rule: the global `code` rule in `web/styles/base.css` applies.

- [ ] **Step 4: Run the check and make sure it passes**

Run:
`CHROMIUM=$(command -v chromium) node scripts/check-issue-thread-layout.mjs`
Expected: PASS.

- [ ] **Step 5: Update the visual evidence.** Follow the sibling
      `patchmill-frontend-review` and `patchmill-visual-evidence` skills. Run
      `CAPTURE_ISSUE_THREADS=1 CHROMIUM=$(command -v chromium) node scripts/check-issue-thread-layout.mjs`.
      Look at the four `docs/screenshots/issue-thread-finished-*.png` files: the
      heading, list, inline code, code block and table are formatted, the code
      block and the table scroll inside the message, and the `<img …>` text
      shows as text. Keep these four files. Restore every other screenshot that
      the run rewrote:
      `git diff --name-only docs/screenshots | grep -v issue-thread-finished- | xargs -r git restore`.

- [ ] **Step 6: Commit**

```bash
git add web/styles/thread.css scripts/check-issue-thread-layout.mjs docs/screenshots/issue-thread-finished-*.png
git commit -m "feat(web): style Markdown blocks in thread messages"
```

### Task 4: Full verification

- [ ] **Step 1: Run the repository checks**

Run:
`npm run lint && npm test && CHROMIUM=$(command -v chromium) npm run test:web && CHROMIUM=$(command -v chromium) node scripts/check-issue-thread-layout.mjs`
Expected: all pass. The unchanged `src/web/markdown-blocks.test.ts` and
`src/web/issue-documents*.test.ts` show that issue-document parsing is
unchanged. `scripts/check-issue-thread-layout.mjs` is not part of `test:web`, so
run it separately.

## Testing Value Gate

- Unit tests pin production behavior at the projection interfaces
  (`projectPiThread`, `createWebSession`): agent Markdown, maintainer plain
  text, the HTML security boundary, and the parse-per-flush contract.
- The recorded-thread browser check pins the rendered DOM, the security boundary
  and the phone overflow in a real browser, end to end from run files.
- Two computed-style assertions prove that the thread styles load. The reference
  screenshots cover the rest of the look. No test asserts CSS values one by one.

## Visual explanation

Tasks 1 and 2 are independent server changes. Task 3 needs Task 1, because its
browser check reads recorded run files through `projectPiThread`. Task 4 closes.

```mermaid
flowchart LR
    T1["Task 1<br/>pi-thread.ts<br/>recorded threads"] --> T4["Task 4<br/>lint, test, test:web,<br/>thread layout check"]
    T2["Task 2<br/>web-session.ts<br/>live stream + final"] --> T4
    T1 --> T3["Task 3<br/>thread.css + recorded-thread check<br/>screenshots"]
    T3 --> T4
    M[markdownBlocks<br/>unchanged] -.-> T1
    M -.-> T2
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
- Final body SHA-256 of this plan:
  `ef146a9b97b211b097737242bade09605c589644aa4eb19f792e58c67d1eff60`.
- Body SHA-256 of the specification compared with this plan:
  `220d2ad5058f88bae808231c3f7c098e547af535e6c8775324967edf41992b79`.
- Outcome: `ready`.
