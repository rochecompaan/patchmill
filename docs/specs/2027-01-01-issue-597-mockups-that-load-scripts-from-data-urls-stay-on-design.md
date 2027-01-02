# Let mockups run scripts from data: URLs in the web viewer

Issue: [#597](https://github.com/rochecompaan/patchmill/issues/597)

## Intent

A maintainer must be able to review a mockup on the issue page. Today,
`docs/mockups/web/run-once-workflow.html` stays on "Loading issues…" in the
viewer and in a new tab. The file is correct. The response policy of
`patchmill serve` refuses its scripts.

## Current behavior

- `DOCUMENT_CSP` in `src/web/response-headers.ts` is the policy of the
  `document` profile. `patchmill serve` sends it with each repository HTML file
  under `/files/`. It has `script-src 'unsafe-inline'`.
- This policy runs inline scripts. It refuses script files and modules from
  `data:` URLs.
- The mockup keeps its modules as `data:text/javascript` URLs in an import map,
  so no module starts.
- The viewer and **Open in new tab** use the same URL and the same headers.

Planning reproduced the fault in Chromium 158 and Firefox 161, in the viewer and
in a new tab. With the change below, the full board appeared in all four cases.

## Design

Add `data:` to `script-src` in `DOCUMENT_CSP`:

```diff
- script-src 'unsafe-inline';
+ script-src 'unsafe-inline' data:;
```

Nothing else in the policy changes. The `app`, `sample` and Mermaid frame
policies do not change.

### Security

The policy already runs any inline script in these files. A script in a `data:`
URL gets no more access than an inline script. These protections do not change:

- `sandbox allow-scripts` gives the file an opaque origin. The file cannot read
  the cookie or the page that contains it.
- `connect-src 'none'` stops `fetch`. The other directives stop scripts, styles,
  images and other resources from network addresses.
- `worker-src 'none'` still refuses workers, also from `data:` URLs.

The policy does not stop a file that navigates its own frame to another address.
An inline script can already do this today, so this change does not add the
risk.

## Approaches

- **Add `data:` to `script-src` (chosen).** It is one word, and it corrects all
  mockups of this type.
- **Change the mockup build to inline scripts.** The issue excludes it. Inline
  modules cannot import each other by name, so the build needs a bundler. Other
  mockups with `data:` modules still fail.
- **Allow `blob:` also.** No mockup needs it, and AC3 permits only `data:`.

## Verification

| Criterion | Method                                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC1, AC2  | `scripts/check-document-sandbox.mjs` loads a `data:` module through an import map, in the viewer and as a top-level tab. CI runs this check in Chromium.          |
| AC3       | `src/web/response-headers.test.ts` and `src/web/issue-file-route.test.ts` compare the full policy. The diff shows that the other policies do not change.          |
| AC4       | A one-time browser check opens the real mockup in the viewer and through **Open in new tab**, in Chromium and Firefox. The pull request records the four results. |

The repository has no Firefox check, and this change does not add one.

## Decisions

- **Architecture.** This change does not alter modules, interfaces or domain
  terms. Domain modeling and codebase design do not apply.
- **Frontend design.** It does not apply. No layout, style or interaction of the
  web client changes, so there is no new mockup.
- **Design of #384.** Its section "Isolation of mockups" quotes the policy. The
  implementation updates that quote. The plan of #384 is a record of finished
  work and stays as it is.

## Out of scope

- The mockup HTML and its build script, `docs/mockups/web/src/build.mjs`.
- The prompt "What name should others see?", which the mockup shows each time it
  opens in the viewer. The isolated frame cannot use browser storage.

## Companion artifacts

- `docs/specs/2027-01-01-issue-597-mockups-that-load-scripts-from-data-urls-stay-on-design-page.html`:
  [Design page](2027-01-01-issue-597-mockups-that-load-scripts-from-data-urls-stay-on-design-page.html)

## Planning review

### 2027-01-01: specification and plan

- **Scope:** this specification, together with
  `docs/plans/2027-01-01-issue-597-mockups-that-load-scripts-from-data-urls-stay-on-plan.md`.
- **Reviewer:** `reviewer`, `openai-codex/gpt-6.3-astra`, thinking level medium,
  configured model. Base `72c53dab`.
- **Reviewed body SHA-256, specification:**
  `513e7ba3add4daa0724594ba7f4a07f2aa04cfc054dec17a7d80cbaa14528803`
- **Reviewed body SHA-256, plan:**
  `86f5243939cb25cbdc65feca3ff78ccbba40a95337a35797407be4f51649e806`
- **Final plan body SHA-256:**
  `86f5243939cb25cbdc65feca3ff78ccbba40a95337a35797407be4f51649e806`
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
  `dacde5476f24fc7ccad6f541e57a6300e4068ead9e4e6958f5a8f5747f42171a`
- **Outcome:** `ready`
