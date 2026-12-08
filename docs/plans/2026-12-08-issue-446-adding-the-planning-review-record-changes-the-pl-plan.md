# Stable planning body hash Implementation Plan

> **For agentic workers:** Execute inline with the sibling `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `planningBody` ignore trailing blank lines, so that adding the
`## Planning review` record does not change the body hash.

**Architecture:** One function changes in
`skills/patchmill-planning/scripts/body-hash.mjs`. The record search and its
errors stay the same. Only the end of the returned body is normalized. The
managed copy under `.patchmill/skills/` is refreshed with `skills update`.

**Tech Stack:** Node.js ES modules, `node:test`.

**Spec:**
[`docs/specs/2026-12-08-issue-446-adding-the-planning-review-record-changes-the-pl-design.md`](../specs/2026-12-08-issue-446-adding-the-planning-review-record-changes-the-pl-design.md)

**Inputs:** the spec above, including its inline visual explanation. There is no
mockup and no spec explainer.

## Global Constraints

- Blank line: a line that matches `/^[ \t]*\r?$/`.
- Body: the lines before the record (or all lines), without trailing blank
  lines, without a `\r` at the end of the last line, each line ended by `\n`. No
  remaining line gives `""`.
- Lines before the last non-blank line keep their raw bytes.
- Fence handling, the duplicate-record error and the last-section error do not
  change.
- Refresh `.patchmill/skills/` and the manifest only with
  `node bin/patchmill.ts skills update`, never by hand.

## Review Focus

- A CRLF document without a final line break must hash the same as the same
  document with a record. Task 1 tests it.
- A whitespace-only line just before the heading (for example `"  "`) must be
  treated as blank. Task 1 tests it.
- A blank line inside the body (between paragraphs) must stay in the body. Task
  1 asserts the full body string.
- A blank line inside a fenced block at the end of the body: the body ends at
  the closing fence, so this cannot occur in a valid document. No test.
- `skills update` must change only the planning files. Task 2 checks the diff.

---

### Task 1: Normalize the end of the body

**Files:**

- Modify: `skills/patchmill-planning/scripts/body-hash.mjs` (`planningBody`, and
  its doc comment)
- Test: `scripts/planning-body-hash.test.mjs`

**Interfaces:**

- Consumes: nothing.
- Produces: `planningBody(text: string): string` and
  `bodyHash(text: string): string`, same signatures as today.

- [ ] **Step 1: Write the failing tests**

Add to `scripts/planning-body-hash.test.mjs`:

```js
test("adding the record does not change the hash", () => {
  const body = ["# Plan", "", "Task A", ""];
  const none = doc(...body);
  const withRecord = doc(...body, "## Planning review", "", "ok", "");
  assert.equal(planningBody(withRecord), "# Plan\n\nTask A\n");
  assert.equal(bodyHash(none), bodyHash(withRecord));
  for (const variant of [
    doc("# Plan", "", "Task A"),
    doc("# Plan", "", "Task A", "", "", ""),
    doc("# Plan", "", "Task A", "  ", "\t", "", "## Planning review", "ok"),
  ])
    assert.equal(bodyHash(variant), bodyHash(none));
});

test("CRLF documents hash the same with and without a record", () => {
  const crlf = (...lines) => lines.join("\r\n");
  const none = crlf("# Plan", "", "Task A", "");
  const noFinal = crlf("# Plan", "", "Task A");
  const withRecord = crlf("# Plan", "", "Task A", "", "## Planning review", "");
  assert.equal(planningBody(withRecord), "# Plan\r\n\r\nTask A\n");
  assert.equal(bodyHash(none), bodyHash(withRecord));
  assert.equal(bodyHash(noFinal), bodyHash(withRecord));
});

test("a document of only blank lines has an empty body", () => {
  assert.equal(planningBody(doc("", "  ", "")), "");
  assert.equal(planningBody(doc("", "## Planning review", "ok")), "");
});
```

Update the existing tests:

- "hashes the whole text when no record exists": keep
  `assert.equal(planningBody(text), text)` and add
  `assert.equal(planningBody(doc("# Plan", "", "Task A", "", "")), text)`.
- "handles CRLF and mixed line endings": change the expected value of
  `planningBody(a)` to `"# Plan\r\nbody\n"`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test scripts/planning-body-hash.test.mjs`

Expected: FAIL in the new tests and in the two updated assertions.

- [ ] **Step 3: Implement the rule in `planningBody`**

After the record loop, take
`record === undefined ? lines : lines.slice(0, record)`. Drop trailing lines
that match `/^[ \t]*\r?$/`. Return `""` when none remain. Remove a final `\r`
from the last line, then return each line followed by `\n`, joined. Update the
doc comment to say that the body excludes trailing blank lines and always ends
with one line feed.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --test scripts/planning-body-hash.test.mjs`

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add skills/patchmill-planning/scripts/body-hash.mjs scripts/planning-body-hash.test.mjs
git commit -m "fix(planning): ignore trailing blank lines in the body hash"
```

### Task 2: Skill text and the managed copy

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md` (the "Review record" section)
- Modify (generated): `.patchmill/skills/patchmill-planning/SKILL.md`,
  `.patchmill/skills/patchmill-planning/scripts/body-hash.mjs`,
  `.patchmill/skills/patchmill-skill-pack.json`

**Interfaces:**

- Consumes: Task 1's `body-hash.mjs`.
- Produces: nothing.

- [ ] **Step 1: Edit the skill text**

In `skills/patchmill-planning/SKILL.md`, replace "Receipt-only edits do not
change the hash." with:

> The helper ignores blank lines at the end of the body, so adding the record
> does not change the hash. Receipt-only edits do not change the hash.

Reflow the paragraph, then run
`npx prettier --check skills/patchmill-planning/SKILL.md` before Step 2.
Expected: no warnings.

- [ ] **Step 2: Refresh the managed copy**

The worktree has no `node_modules` of its own. Without it, `skills update`
resolves packages from another checkout. Run in the worktree: `npm ci`

Then run: `node bin/patchmill.ts skills update`

Expected: the command reports written files. `git status --short .patchmill`
lists only `patchmill-planning/SKILL.md`,
`patchmill-planning/scripts/body-hash.mjs` and `patchmill-skill-pack.json`. If
another path changes, stop and report it. Do not edit managed files by hand.

- [ ] **Step 3: Check that both copies agree**

Run: `diff -r skills/patchmill-planning .patchmill/skills/patchmill-planning`

Expected: no output.

- [ ] **Step 4: Run the repository checks**

Run: `npm test` and `npm run lint`

Expected: both pass.

- [ ] **Step 5: Commit**

```bash
git add skills/patchmill-planning/SKILL.md .patchmill/skills
git commit -m "docs(planning): say that adding the record keeps the body hash"
```

## Verification

The Testing Value Gate allows the Task 1 tests: they pin a bug fix in a helper
that planners run on every review. The skill-text change has no test. Check it
by inspection and by `npm run lint`. The managed copy is checked by `diff -r`
and the manifest by the existing `skills update` hash check. No dependency
changes, so no Nix build.

## Visual explanation

Task order and ownership:

```text
Task 1  skills/patchmill-planning/scripts/body-hash.mjs   (+ tests)
  └─ Task 2  skills/patchmill-planning/SKILL.md
               └─ skills update → .patchmill/skills/** + manifest
                    └─ npm test, npm run lint
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: the spec and the plan together (no gate; the boundary is the start of
  implementation).
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision: `61a7100`.
- Reviewed body SHA-256: spec
  `9d5ba636118a91188a8412083400071277e23f5d4d9408dfe293fbdbc5458e1f`; plan
  `53cbc6aaa0869260f1e1574dd4ac07da573dc8bd9bd8d0a5a912c8974c69ca35`. The plan
  was compared with the spec at that hash.
- Survey: `planningBody` and `bodyHash` in
  `skills/patchmill-planning/scripts/body-hash.mjs` are pure functions. Nothing
  in `src/`, `bin/`, `test-support/` or `web/` reads body hashes. The site guide
  does not describe how the body is cut. All manifest hashes match the managed
  copy. The reviewer ran the plan's tests against a scratch implementation: all
  13 pass, and exactly the 5 new or updated tests fail on the base helper. All 6
  rows of the spec's Results table reproduce.
- Findings and dispositions:
  - No blockers.
  - S1 (plan): the LF regression test used two blank lines before the heading,
    not the single MD022 blank line from the issue. Accepted: `withRecord` now
    has one blank line.
  - S2 (plan): the skill-text edit must be reflowed before `skills update`
    copies it. Accepted: Task 2 Step 1 runs `prettier --check` first.
  - S3 (spec): `planning-review.md` does not mention the helper. Accepted:
    reworded the "Skill text" section.
- Confirmation: not required, because there were no blockers.
- Limits: the reviewer did not run `npm ci`, `skills update`, `npm test` or
  `npm run lint` in the worktree.
- Final body SHA-256: spec
  `7a4af57d288a37f17d5845bc6be102f55e94d82a75abb14395e458934f8ab647`; plan
  `1d861d74ae09c07e690f899562e5e7189ee24c9863b861e9311553322d947a2f`. The plan
  was compared with the spec at that hash. These hashes use the rule that this
  change introduces. The helper at base `61a7100` still includes the blank line
  before this record and gives spec
  `5c2af6c13a2c38842f4016f81f9d526d696cf1abd2c86e06bddf6eeaf44921f6` and plan
  `3c91b5681096689b7289fa03fe8d383398ac80f444cf8fccc8e2fc4688c67c76`.
- Outcome: `ready`.
