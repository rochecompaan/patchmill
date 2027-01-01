# Mockups with data: scripts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Mockups that load modules from `data:` URLs run in the web viewer and
in a new tab.

**Architecture:** One source expression is added to the policy string of the
`document` profile. The code that selects and sends the policy does not change.

**Tech Stack:** TypeScript on Node.js, `node:test`, Chromium over CDP, Firefox
over WebDriver BiDi.

**Spec:**
`docs/specs/2027-01-01-issue-597-mockups-that-load-scripts-from-data-urls-stay-on-design.md`

**Design page:**
`docs/specs/2027-01-01-issue-597-mockups-that-load-scripts-from-data-urls-stay-on-design-page.html`

There is no new mockup, because frontend design does not apply.

## Global Constraints

- The `document` policy differs from the current one only by `data:` in
  `script-src`: `script-src 'unsafe-inline' data:;`.
- The `app`, `sample` and Mermaid frame policies do not change.
- Do not change files under `docs/mockups/` or `web/`.
- Add no npm dependency.

## Review Focus

- A `data:` module in a file that opens as a top-level tab: it runs (Task 1).
- A file with `data:` modules that calls the API or reads the parent page: both
  still fail (Task 1, existing assertions in the same probe).

---

### Task 1: Allow data: scripts in the document policy

**Files:**

- Modify: `src/web/response-headers.ts` (`DOCUMENT_CSP`)
- Modify:
  `docs/specs/2026-11-20-issue-384-show-an-issue-s-spec-plan-and-mockups-on-the-liv-design.md`
  (section "Isolation of mockups")
- Test: `src/web/response-headers.test.ts`, `src/web/issue-file-route.test.ts`,
  `scripts/check-document-sandbox.mjs`

**Interfaces:** `setResponseHeaders(response, profile)` keeps its signature.

- [ ] **Step 1: Change the expected policy.** In `DOCUMENT_CSP` of both
      `*.test.ts` files, replace `script-src 'unsafe-inline';` with
      `script-src 'unsafe-inline' data:;`.

- [ ] **Step 2: Extend the browser probe.** In
      `scripts/check-document-sandbox.mjs`, put an import map before the script
      of `PROBE`, and make that script a module:

  ```html
  <script type="importmap">
    {
      "imports": { "probe": "data:text/javascript,export default 'ran'" }
    }
  </script>
  <script type="module">
  ```

  Add this line after `const results = {};`:

  ```js
  try {
    results.module = (await import("probe")).default;
  } catch {
    results.module = "threw";
  }
  ```

  Add one assertion beside the `fetch` assertion of the frame, and one beside
  the `fetch` assertion of the top-level tab:

  ```js
  assert.equal(frame.module, "ran", "frame data: module");
  assert.equal(top.module, "ran", "top-level data: module");
  ```

- [ ] **Step 3: Run the tests and see them fail.**

  ```sh
  node --test src/web/response-headers.test.ts src/web/issue-file-route.test.ts
  node scripts/check-document-sandbox.mjs
  ```

  Expected: one failed test in each file, because the actual policy has no
  `data:` in `script-src`. The browser check stops with `frame data: module` and
  `'threw' !== 'ran'`.

- [ ] **Step 4: Change the policy.** In `DOCUMENT_CSP` of
      `src/web/response-headers.ts`, make the same replacement as in Step 1.

- [ ] **Step 5: Run the commands of Step 3 again.** Expected: all tests pass,
      and the browser check prints `Document sandbox check passed`.

- [ ] **Step 6: Update the design of #384.** In the policy block of "Isolation
      of mockups", make the same replacement. Keep the other lines of the block.

- [ ] **Step 7: Run the repository checks.**

  ```sh
  npm run lint
  npm test
  npm run test:web
  git diff origin/main -- src/web/response-headers.ts
  ```

  Expected: all checks pass. The diff shows one changed line, in `DOCUMENT_CSP`.

- [ ] **Step 8: Commit.**

  ```sh
  git add src/web scripts/check-document-sandbox.mjs docs/specs
  git commit -m "fix(web): run data: scripts of mockups in the viewer"
  ```

### Task 2: Check the real mockup in Chromium and Firefox

**Files:** none in the repository. The script and its screenshots stay in a
scratch directory.

Planning wrote and ran this script at `/tmp/p597/run/check-mockup.mjs`. If the
file still exists, use it. If not, write it again from these facts:

- Start `startServeServer` as `scripts/check-document-sandbox.mjs` does, with
  the sample data source. Add one artifact to issue 210: `kind: "mockup"`, ID
  `mockup-0123456789ab`, and
  `preview: { kind: "page", url: "/files/issues/210/mockup-0123456789ab" }`.
  `documentFile` returns `docs/mockups/web/run-once-workflow.html`.
- Chromium: use CDP, as `scripts/check-document-sandbox.mjs` does.
- Firefox: start
  `firefox --headless --no-remote --profile <new directory> --remote-debugging-port 0`.
  Read `WebDriver BiDi listening on ws://…` from stderr, and connect to that
  address plus `/session`. Use `session.new`, `browsingContext.getTree`,
  `browsingContext.navigate` and `script.evaluate`.
- Open `/#/issue/210`, select the mockup button, and examine the viewer frame.
  Then select the **Open in new tab** link with user activation, and examine the
  new tab.
- A case passes when the document has no text "Loading issues…" and has at least
  one `.card` element.

- [ ] **Step 1: Run the check in both browsers.**

  ```sh
  node /tmp/p597/run/check-mockup.mjs "$PWD" chromium
  node /tmp/p597/run/check-mockup.mjs "$PWD" firefox
  ```

  Expected: `viewer: PASS` and `new-tab: PASS` for each browser. Without Task 1,
  all four cases print `FAIL`.

- [ ] **Step 2: Look at the four screenshots** beside the script. Each one shows
      the board behind the prompt "What name should others see?".

- [ ] **Step 3: Record the results in the pull request.** Give the browser
      versions (`chromium --version`, `firefox --version`) and the result of the
      viewer and of **Open in new tab** for each browser.

## Planning review

### 2027-01-01: specification and plan

- **Scope:** this plan, together with
  `docs/specs/2027-01-01-issue-597-mockups-that-load-scripts-from-data-urls-stay-on-design.md`.
- **Reviewer:** `reviewer`, `openai-codex/gpt-6.3-astra`, thinking level medium,
  configured model. Base `72c53dab`.
- **Reviewed body SHA-256, specification:**
  `513e7ba3add4daa0724594ba7f4a07f2aa04cfc054dec17a7d80cbaa14528803`
- **Reviewed body SHA-256, plan:**
  `86f5243939cb25cbdc65feca3ff78ccbba40a95337a35797407be4f51649e806`
- **Compared specification body SHA-256 (final):**
  `dacde5476f24fc7ccad6f541e57a6300e4068ead9e4e6958f5a8f5747f42171a`
- **Design page Git object:** `c6711c1a4e84239412d19f56ce8efec46199d32d`
- **Survey:** `serveIssueFile()` selects the `document` profile, and
  `response-headers.ts` owns the policy. The viewer and the new tab use the same
  URL. The change needs no new seam, adapter or mockup.
- **PR-597-01 (blocker), accepted:** the specification and the design page said
  that the file cannot use the network. The policy does not stop a file that
  navigates its own frame. Both documents now name the actual restrictions and
  this limit.
- **PR-597-02 (suggestion), accepted:** the scratch script counted more elements
  than `.card`. It now counts only `.card`, as the plan says. All four cases
  failed without the change and passed with it.
- **Inspection limits:** the reviewer did not start a browser or run tests.
- **Confirmation:** both findings are resolved, and there are no new blockers.
- **Final body SHA-256:**
  `86f5243939cb25cbdc65feca3ff78ccbba40a95337a35797407be4f51649e806`
- **Outcome:** `ready`
