# Triage skips issues with a Linked pull request — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** `runTriage` skips each candidate that has a Linked pull request,
prints a warning, and starts no Pi session and no host write for it.

**Architecture:** A pure function `linkedPullRequests` in
`src/kernel/pull-request.ts` owns the matching rule. `runTriage` reads the open
pull requests and the push repository once, after candidate selection and before
the `selected` progress event, and removes linked candidates.

**Tech Stack:** TypeScript, Node `node:test`, `FakeHost` and `createTriagePi` in
`test-support/`.

**Spec:**
[`docs/specs/2026-11-28-issue-382-triage-should-check-for-issues-already-being-wor-design.md`](../specs/2026-11-28-issue-382-triage-should-check-for-issues-already-being-wor-design.md)

Plan inputs: the spec, its inline visual explanation, and its companion
`GLOSSARY.md` entry **Linked pull request**. The spec has no mockup and no HTML
companion.

## Global Constraints

- Linked rule: `state === "open"`,
  `ownsPullRequest(pr, pr.headBranch, pushRepository)`, and
  `isIssueBranch(issue, pr.headBranch)`. No base-branch check. Draft state
  ignored.
- Warning messages passed to the existing `warn(issue, message)` in `runTriage`,
  exactly:
  - one: `open pull request is linked: #<n> <url>; skipping.`
  - several: `open pull requests are linked: #<n> <url>, #<m> <url>; skipping.`
    (ascending number order)
- Read failure: `runTriage` rejects with an `Error` whose message is
  `Cannot read open pull requests: <cause message>`, with `cause` set.
- No candidate means no `listOpenPullRequests` or `pushRepository` call.
- The skip applies to automatic, explicit `--issue`, and dry-run modes.
- `TriageDeps`, `selectTriageCandidates`, and the board do not change.

## Review Focus

1. Issue-number prefix collision: a pull request on `agent/issue-38-x` must not
   skip issue 3. Covered by the Task 1 test.
2. A fork with the same branch name must not skip the issue. Covered by Task 1.
3. A needs-info issue with a trusted reply and a Linked pull request must be
   skipped, not resumed. Covered by the Task 2 automatic test.
4. The `issues:` progress total must exclude skipped issues, so the run does not
   end as `partial`. Covered by the Task 2 automatic test (`selected` total).
5. A pull request read failure must not leave half-applied state. Covered by the
   Task 2 failure test (no launches, no writes).

---

### Task 1: `linkedPullRequests`

**Files:**

- Modify: `src/kernel/pull-request.ts`
- Test: `src/kernel/pull-request.test.ts`

**Interfaces:**

- Consumes: `ownsPullRequest` (same file), `isIssueBranch` from `./names.ts`.
- Produces:
  `linkedPullRequests(issue: number, pullRequests: readonly PullRequest[], pushRepository: string): PullRequest[]`,
  sorted by ascending `number`.

- [ ] **Step 1: Write the failing test**

In `src/kernel/pull-request.test.ts`, add
`test("linkedPullRequests keeps open pull requests from the push repository on the issue's branches")`.
Use the file's `pr()` helper. Input, for issue 9 and push repository `Me/Repo`:

- `pr({ number: 5, headBranch: "agent/issue-9-x--plan" })`
- `pr({ number: 3, headBranch: "agent/issue-9-x", baseBranch: "release" })`
- `pr({ number: 4, headBranch: "agent/issue-9", draft: true })`
- `pr({ number: 6, headBranch: "agent/issue-9-x", headRepository: "outsider/repo" })`
- `pr({ number: 7, headBranch: "agent/issue-9-x", headRepository: null })`
- `pr({ number: 8, state: "merged" })` and `pr({ number: 10, state: "closed" })`
- `pr({ number: 11, headBranch: "agent/issue-98-x" })`
- `pr({ number: 12, headBranch: "feature/issue-9" })`

Assert that `linkedPullRequests(9, input, "Me/Repo").map((p) => p.number)`
equals `[3, 4, 5]`. Also assert that `linkedPullRequests(9, [], "me/repo")`
equals `[]`.

- [ ] **Step 2: Run the test and see it fail**

Run: `node --test src/kernel/pull-request.test.ts` Expected: FAIL, because
`linkedPullRequests` is not exported.

- [ ] **Step 3: Implement `linkedPullRequests`**

Filter with the Global Constraints rule, then sort a copy by `number`. Add a
one-line doc comment that names the Linked pull request term.

- [ ] **Step 4: Run the test and see it pass**

Run: `node --test src/kernel/pull-request.test.ts` Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/kernel/pull-request.ts src/kernel/pull-request.test.ts
git commit -m "feat(kernel): find the Linked pull requests of an issue (#382)"
```

### Task 2: triage skips linked issues

**Files:**

- Modify: `src/kernel/triage.ts` (`runTriage`, between candidate selection and
  `onProgress({ type: "selected" })`)
- Test: `src/kernel/triage.test.ts`
- Modify: `site/src/content/docs/using-patchmill/triage.md` (section
  `## Candidates`), `docs/agents/triage-labels.md`, and `HELP` in
  `src/cli/commands/triage/main.ts`

**Interfaces:**

- Consumes: `linkedPullRequests` from Task 1; `host.listOpenPullRequests()` and
  `host.pushRepository()` from `TriageDeps.host`.
- Produces: no new exports.

Test helper: in `triage.test.ts`, add a small `openPr(number, headBranch)`
factory that returns an open `PullRequest` with `headRepository: "fixture/repo"`
(the `FakeHost` default push repository), `baseBranch: "main"`, and the URL
`https://example.invalid/pull/<number>`. Give `setup` an optional fourth
parameter `hostState: Partial<FakeHostState> = {}`, spread into its
`writeFakeHostState` call after `issues`. Tests pass `{ pullRequests: [...] }`
and, in test 3, `pushRepository`.

- [ ] **Step 1: Write the failing tests**

1. `test("automatic triage skips untriaged and replied needs-info issues with a Linked pull request")`:
   issues `issue(8)`, `issue(9, ["needs-info"])` with a trusted reply from
   `owner` (no kernel status comment, so the reply counts), and `issue(10)`.
   Pull requests `openPr(12, "agent/issue-8-fix")`,
   `openPr(15, "agent/issue-9-x--spec")`, `openPr(13, "agent/issue-9-x")`. Pi
   outputs `[block()]`. Record progress events with `onProgress`. Assert:
   - the result is `[{ issue: 10, status: "ready", applied: true }]`;
   - the `launches` file has exactly one line;
   - the `selected` event has `total: 1`, and the one `triaged` event has
     `total: 1`;
   - issues 8 and 9 keep their labels and have no new comments;
   - stderr contains
     `Warning: Issue #8: open pull request is linked: #12 https://example.invalid/pull/12; skipping.`
   - stderr contains
     `Warning: Issue #9: open pull requests are linked: #13 https://example.invalid/pull/13, #15 https://example.invalid/pull/15; skipping.`

2. For each of `{ issue: 9 }` and `{ issue: 9, dryRun: true }`, add a test named
   `explicit triage skips an issue with a Linked pull request: <options>`
   (options as JSON). Use `issue(9, ["in-progress"])` with
   `openPr(12, "agent/issue-9-x")`. Assert the result is `[]`, no `launches`
   file exists, labels stay `["in-progress"]`, the host `calls` contain no
   `setLabels`, and stderr has the one-pull-request warning.

3. `test("triage compares the head repository with the push repository")`: write
   the fake state with `pushRepository: "me/fork"` and issues `issue(3)` and
   `issue(4)`. Pull requests: `openPr(20, "agent/issue-38-x")` and
   `openPr(21, "agent/issue-3-x")` (head `fixture/repo`, the issue repository),
   and `{ ...openPr(22, "agent/issue-4-x"), headRepository: "me/fork" }`. Pi
   outputs `[block()]`. Assert the result is
   `[{ issue: 3, status: "ready", applied: true }]` and stderr warns for issue 4
   with `#22`. This fails if the code compares with `host.repository()`.

4. `test("an unreadable pull request list rejects triage before any session or write")`:
   `issue(9)`; replace `f.host.listOpenPullRequests` with a function that throws
   `new Error("gh failed")`. Assert `f.run()` rejects with message
   `Cannot read open pull requests: gh failed`, no `launches` file exists, and
   the issue labels are unchanged.

5. `test("triage without candidates reads no pull requests")`:
   `issue(9, ["agent-ready"])`. Assert the result is `[]` and the host `calls`
   contain neither `listOpenPullRequests` nor `pushRepository`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `node --test src/kernel/triage.test.ts` Expected: tests 1 to 4 FAIL; test 5
can already pass.

- [ ] **Step 3: Implement the skip in `runTriage`**

After the candidate loop and before the `selected` event: when `candidates` is
not empty, read both host values with `Promise.all` inside `try`. On failure,
throw the Global Constraints error. Then keep only candidates whose
`linkedPullRequests(...)` result is empty, and call `warn` with the exact text
for each removed one. The kept list replaces `candidates` for the per-issue
loop, the `selected` total, and the `triaged` total.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test src/kernel/triage.test.ts` Expected: PASS, with the existing
tests unchanged.

- [ ] **Step 5: Update the triage page**

In `## Candidates`, after the sentence on explicit `--issue N`, add: triage
skips any candidate, including an explicit one and in a dry run, that has an
open pull request from an `agent/issue-N` branch in the repository Patchmill
pushes to, whatever its target branch. It prints a warning, starts no session,
and changes nothing, so the warning repeats on each later triage pass until a
human acts. If Patchmill cannot read open pull requests, triage stops before its
first session.

In `docs/agents/triage-labels.md`, extend the `--issue N` sentence: an issue
with a Linked pull request is skipped, also with `--issue N`. In the `HELP`
constant of `src/cli/commands/triage/main.ts`, change
`Use --issue to triage any issue.` to
`Use --issue to triage any issue without a linked open pull request.` No
existing test asserts that help line; check with
`grep -rn "triage any issue" src`.

- [ ] **Step 6: Run the full checks**

Run: `npm test` and `npm run lint`. Expected: both exit 0.

- [ ] **Step 7: Commit**

```bash
git add src/kernel/triage.ts src/kernel/triage.test.ts src/cli/commands/triage/main.ts \
  site/src/content/docs/using-patchmill/triage.md docs/agents/triage-labels.md
git commit -m "fix(kernel): triage skips issues with a Linked pull request (#382)"
```

## Verification

The unit tests above prove the matching rule and each triage mode. The
documentation change has no test; `npm run lint` checks its format.

## Visual explanation

Task order and ownership:

```text
Task 1  src/kernel/pull-request.ts   linkedPullRequests (pure rule, D1)
  └─▶ Task 2  src/kernel/triage.ts   runTriage reads PRs once, skips, warns (D2–D5)
              site/…/triage.md, docs/agents/triage-labels.md,
              triage HELP text       document the rule
```

## Planning review

### Review 1 — combined pass (spec and plan)

- Scope: this plan, with the specification
  `docs/specs/2026-11-28-issue-382-triage-should-check-for-issues-already-being-wor-design.md`.
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `879a7a0feb95d8128007c4cbf1de450f11f30020`.
- Reviewed body SHA-256 (initial pass): not captured before the accepted edits.
  The confirmation pass below reviewed the final bodies.
- Specification compared with the plan: spec body SHA-256
  `92b275fa386d518ac2854fe05b58ff61eb1404f86aec91f367bc9f5a69d596a3` (current,
  with the record's blank line).
- Survey: the reviewer read `runTriage`, `selectTriageCandidates`,
  `ownsPullRequest`, `isIssueBranch`, `merge-conflicts.ts`,
  `board-projection.ts`, the host adapters, `FakeHost`, the triage CLI and
  progress reporter, and the Runner shell error path. It ran the baseline
  `pull-request` and `triage` tests (59 pass). It confirmed that dropping the
  base-branch condition matches how `findPullRequest` and `wrongTarget` treat a
  mistargeted pull request.
- Findings (no blockers):
  - S1 (plan): the loop and the `triaged` total must use the kept list.
    Accepted: Task 2 Step 3 and test 1 updated.
  - S2 (plan): test 3 could not tell the push repository from the issue
    repository. Accepted: test 3 uses `pushRepository: "me/fork"`; the `setup`
    helper takes `hostState`.
  - S3 (spec and plan): `docs/agents/triage-labels.md` and the triage help text
    become wrong. Accepted: criterion 5 and Task 2 Step 5 update both.
  - S4 (spec): the warning repeats on each triage pass. Accepted: D2 and the
    docs step say so.
- Inspection limits: `node_modules` is not installed, so the reviewer did not
  run `npm test` or lint. It read the Mermaid diagram as source.
- Confirmation: a fresh scoped confirmation verified S1–S4 against the source
  and found no blocker. Its note N1 (name the `FakeHostState` type import) is
  rejected: `npm test` runs `check:types`, which reports a missing import, and
  the plan already says to use `FakeHostState`.
- Record edit: adding this record put one blank line at the end of the body,
  before the heading. Without that line the body hashes to the confirmed
  `de20a3d11a1e0423ba7d9e5bf1aa493892fcd90bdd51997bf21ae5d3c176917b`. No other
  change.
- Final body SHA-256:
  `316db53ee178a842135f24d09048827be2cef9373d61b5d9192d69cce0147718`.
- Outcome: `ready`.
