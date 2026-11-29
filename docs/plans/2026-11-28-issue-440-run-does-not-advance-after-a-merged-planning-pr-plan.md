# Forgejo deleted head branch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** The Forgejo adapter reports the original head branch name of a pull
request after Forgejo deletes the branch, so a merged planning pull request
passes its gate.

**Architecture:** One private function in `src/host/forgejo-tea.ts` chooses the
head branch name: `head.ref`, or `head.label` when `head.ref` is a `refs/pull/`
reference. `mapPull` uses it, and `listPullRequests` filters on the mapped name.
The kernel does not change.

**Tech Stack:** TypeScript, Node.js `node:test`, `tea` CLI JSON.

**Spec:**
[`docs/specs/2026-11-28-issue-440-run-does-not-advance-after-a-merged-planning-pr-design.md`](../specs/2026-11-28-issue-440-run-does-not-advance-after-a-merged-planning-pr-design.md)

## Inputs

- The spec above, including its `## Visual explanation`. The spec has no mockups
  or linked visualizations.

## Global Constraints

- Change only the Forgejo adapter and the `Host.listPullRequests` comment. No
  change to `src/host/github-gh.ts`, `src/host/github-open-pulls.ts`,
  `src/kernel/pull-request.ts`, or `src/kernel/planning-workspace.ts`.
- Use `head.label` only when `head.ref` starts with `refs/pull/`.
- Remove any text up to and including the last `:` from `head.label`.
- If `head.label` is missing or empty, keep `head.ref`.

## Review Focus

- A pull request whose branch exists must keep `headBranch === head.ref`, even
  when `head.label` differs. The existing tests have no `label`. Task 1 adds a
  case with a different label.
- A deleted-branch pull request whose label is another branch must not match.
  Task 1 asserts that `listPullRequests("missing")` and a wrong name return
  `[]`.
- A raw pull request without a `label` field must not throw. Task 1 includes it.
- An open pull request with a deleted branch in `listOpenPullRequests`. Task 1
  covers it.
- The full gate path through the real adapter. Task 2 connects `ForgejoHost` to
  `planningWorkspace`.

---

### Task 1: Map the Forgejo head branch from the label after deletion

**Files:**

- Modify: `src/host/forgejo-tea.ts` (`RawPull` at about line 35, `mapPull` at
  about line 66, `listPullRequests` at about line 338)
- Modify: `src/host/types.ts` (comment on `listPullRequests`, about line 61)
- Test: `src/host/forgejo-tea.test.ts`

**Interfaces:**

- Consumes: nothing new.
- Produces: `PullRequest.headBranch` from Forgejo is the original branch name
  for a deleted branch. No signature changes.

- [ ] **Step 1: Write the failing tests**

Add after the existing `listPullRequests maps ...` loop in
`src/host/forgejo-tea.test.ts`. They reuse the file's `pr` constant and
`fixture` helper:

```ts
test("listPullRequests finds a merged pull request after the head branch is deleted", async () => {
  const deleted = {
    ...pr,
    merged: true,
    head: {
      ref: "refs/pull/1/head",
      label: "agent/issue-9--spec",
      repo: { full_name: "owner/repo" },
    },
  };
  const otherDeleted = {
    ...deleted,
    number: 2,
    head: { ...deleted.head, ref: "refs/pull/2/head", label: "other" },
  };
  const noLabel = {
    ...deleted,
    number: 3,
    head: { ref: "refs/pull/3/head", repo: { full_name: "owner/repo" } },
  };
  const { host } = fixture(JSON.stringify([otherDeleted, noLabel, deleted]));
  const found = await host.listPullRequests("agent/issue-9--spec");
  assert.deepEqual(
    found.map((p) => [p.number, p.state, p.headBranch, p.headRepository]),
    [[1, "merged", "agent/issue-9--spec", "owner/repo"]],
  );
  assert.deepEqual(await host.listPullRequests("refs/pull/1/head"), []);
});

test("the head label is used only for a refs/pull head and loses an owner prefix", async () => {
  const existing = {
    ...pr,
    head: { ref: "topic", label: "owner:other", repo: null },
  };
  const prefixed = {
    ...pr,
    number: 2,
    head: { ref: "refs/pull/2/head", label: "owner:topic", repo: null },
  };
  const { host } = fixture(JSON.stringify([existing, prefixed]));
  assert.deepEqual(
    (await host.listPullRequests("topic")).map((p) => p.number),
    [1, 2],
  );
  assert.deepEqual(await host.listPullRequests("other"), []);
});

test("an open pull request with a deleted head branch keeps its branch name", async () => {
  const { host } = fixture(
    JSON.stringify([
      {
        ...pr,
        state: "open",
        head: {
          ref: "refs/pull/1/head",
          label: "topic",
          repo: { full_name: "owner/repo" },
        },
      },
    ]),
  );
  assert.deepEqual(
    (await host.listOpenPullRequests()).map((p) => p.headBranch),
    ["topic"],
  );
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run:
`node --test --test-name-pattern="head branch is deleted|head label|deleted head branch keeps" src/host/forgejo-tea.test.ts`

Expected: the three new tests FAIL. The first gets `[]`, the second gets `[1]`,
and the third gets `["refs/pull/1/head"]`.

- [ ] **Step 3: Implement the mapping**

In `src/host/forgejo-tea.ts`, change the `head` field of `RawPull`:

```ts
  head: {
    ref: string;
    /** The branch name; Forgejo keeps it here after it deletes the branch. */
    label?: string;
    repo: { full_name: string } | null;
  };
```

Add before `mapPull`:

```ts
/**
 * Forgejo reports `head.ref` as `refs/pull/N/head` once the head branch is
 * deleted; the branch name survives in `head.label`. Git branch names cannot
 * contain ":", so an "owner:" prefix is safe to drop.
 */
function headBranch(head: RawPull["head"]): string {
  if (!head.ref.startsWith("refs/pull/")) return head.ref;
  const label = head.label?.slice(head.label.lastIndexOf(":") + 1);
  return label ? label : head.ref;
}
```

In `mapPull`, replace `headBranch: raw.head.ref,` with
`headBranch: headBranch(raw.head),`.

Replace the body of `listPullRequests`:

```ts
  async listPullRequests(branch: string): Promise<PullRequest[]> {
    return (await this.pages<RawPull>("/repos/{owner}/{repo}/pulls?state=all"))
      .map(mapPull)
      .filter((pr) => pr.headBranch === branch);
  }
```

In `src/host/types.ts`, change the `listPullRequests` comment to:

```ts
/**
 * Pull requests into this repository whose head branch is named `branch`,
 * from any head repository. The branch can be deleted; `headBranch` is then
 * still its original name. Use the kernel's findPullRequest to pick one.
 */
```

- [ ] **Step 4: Run the adapter tests to verify they pass**

Run: `node --test src/host/forgejo-tea.test.ts`

Expected: all tests PASS, including the existing `listPullRequests maps ...` and
`open PRs paginate ...` tests.

- [ ] **Step 5: Commit**

```bash
git add src/host/forgejo-tea.ts src/host/forgejo-tea.test.ts src/host/types.ts
git commit -m "fix(forgejo): find pull requests whose head branch was deleted"
```

### Task 2: Prove that the gate passes through the real Forgejo adapter

**Files:**

- Test: `src/host/forgejo-tea.test.ts`

**Interfaces:**

- Consumes: `ForgejoHost` from Task 1; `planningWorkspace` from
  `src/kernel/planning-workspace.ts`; `DEFAULT_CONFIG` from
  `src/config/config.ts`.
- Produces: nothing for later tasks.

- [ ] **Step 1: Write the test**

Add imports to `src/host/forgejo-tea.test.ts`:

```ts
import { DEFAULT_CONFIG } from "../config/config.ts";
import { planningWorkspace } from "../kernel/planning-workspace.ts";
```

Add the test:

```ts
test("a merged spec pull request with a deleted head branch passes the spec gate", async () => {
  const merged = {
    ...pr,
    merged: true,
    base: { ref: "main" },
    head: {
      ref: "refs/pull/1/head",
      label: "agent/issue-9-add-login--spec",
      repo: { full_name: "owner/repo" },
    },
  };
  const { host } = fixture(JSON.stringify([merged]));
  const result = await planningWorkspace({
    host,
    workflow: {
      ...DEFAULT_CONFIG.workflow,
      specApproval: { required: true },
      planApproval: { required: false },
    },
    issue: {
      number: 9,
      title: "Add login",
      body: "",
      labels: [],
      state: "open",
      url: "https://host/9",
      author: "author",
      createdAt: "today",
      comments: [],
    },
    branches: [],
    baseBranch: "main",
    baseSlugs: ["add-login"],
  });
  assert.equal(result.kind, "workspace");
  if (result.kind !== "workspace") return;
  assert.equal(result.workspace.stage, "implementation");
  assert.deepEqual(result.workspace.merged, ["spec"]);
  assert.equal(result.workspace.branch, "agent/issue-9-add-login");
});
```

- [ ] **Step 2: Check that the test proves the fix**

Run `git checkout 879a7a0 -- src/host/forgejo-tea.ts` to restore the adapter
from the base revision, before Task 1. Then run
`node --test --test-name-pattern="passes the spec gate" src/host/forgejo-tea.test.ts`.

Expected: FAIL. The stage is `spec`, not `implementation`.

Run `git checkout HEAD -- src/host/forgejo-tea.ts`, then the same command.

Expected: PASS.

Run `git status --short`. Expected: only `src/host/forgejo-tea.test.ts` is
changed. If `src/host/forgejo-tea.ts` shows, restore it with
`git checkout HEAD -- src/host/forgejo-tea.ts`.

- [ ] **Step 3: Run the full checks**

Run: `npm test` and `npm run lint`

Expected: both exit 0.

- [ ] **Step 4: Commit**

```bash
git add src/host/forgejo-tea.test.ts
git commit -m "test(forgejo): a merged planning PR with a deleted head passes its gate"
```

## Verification

Task 1 tests the adapter's parsing and its `listPullRequests` contract. These
tests pass the Testing Value Gate: they cover a host API contract and a bug fix.
Task 2 tests the user-visible behavior: the gate passes through the real adapter
and kernel selection. `npm test` and `npm run lint` cover type checks, the other
suites, formatting, and Markdown.

## Visual explanation

The tree shows the task order and what each task owns:

```text
Task 1  src/host/forgejo-tea.ts        headBranch(), mapPull, listPullRequests
        src/host/types.ts              listPullRequests comment
        src/host/forgejo-tea.test.ts   adapter contract tests
  │
  ▼
Task 2  src/host/forgejo-tea.test.ts   ForgejoHost → planningWorkspace gate test
        npm test, npm run lint
```

## Planning review

### Pass 1

- Scope: implementation plan and specification together (other document:
  `docs/specs/2026-11-28-issue-440-run-does-not-advance-after-a-merged-planning-pr-design.md`).
- Reviewer: canonical `reviewer` agent, model `claude-bridge/claude-opus-5-5`,
  thinking `high`, base revision `879a7a0`.
- Reviewed body SHA-256: the initial pass read the uncommitted drafts. Their
  hashes were not recorded before the accepted suggestion edits below.
- Survey: the defect is in `mapPull` and `listPullRequests` in
  `src/host/forgejo-tea.ts`. `findPullRequest` and `planningWorkspace` already
  handle a deleted branch. The GitHub adapter keeps `headRefName`. The reviewer
  applied the plan in a scratch copy: the four new tests fail before the fix and
  pass after it. Types, ESLint, and Prettier pass.
- Findings: no blockers.
  - S1 (spec, suggestion): the merge conflict check also reads `headBranch`.
    Accepted: the spec names this consumer and accepts its effect.
  - S2 (spec, suggestion): an issue stuck after the workaround with a
    different-slug branch stays stuck. Maintainer ruling: keep it out of scope
    and add a recovery note. Accepted: the spec non-goal gives the recovery
    step.
  - S3 (plan, suggestion): the revert step in Task 2 depends on the commit
    layout. Accepted: Task 2 restores from `879a7a0` and checks `git status`.
- Inspection limits: no live Forgejo check of `head.label`; the evidence is the
  maintainer comment. No `node_modules` in the worktree; the reviewer used the
  main checkout's modules in a scratch copy.
- Confirmation: not required, because no blocker was found. The edits apply only
  accepted suggestions.
- Compared specification body SHA-256:
  `d5af080a9010e13abbe0da89721f08a804e57147e23da5fdd825c71a20f79735`.
- Final body SHA-256:
  `230ec6feb522116a5991172df05d997fcb80a94304ce00ce1f33e8818bc8ad2f`.
- Outcome: `ready`.
