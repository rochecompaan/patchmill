# Keep absolute local paths out of issue comments Implementation Plan

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Issue comments that Patchmill writes contain no repository root and no
home directory, and outcome comments still point to the session log.

**Architecture:** `verifyOutcome` receives a run ID and a relative log reference
from the new `logReference` function, not an absolute path. Both host adapters
pass each comment body through the new `redactLocalPaths` function in
`commentIssue`. The Retro skill tells its agent to cite relative or `~` paths.

**Tech Stack:** TypeScript on Node 24, `node:test`.

**Spec:**
[`docs/specs/2026-12-06-issue-378-run-outcome-comments-leak-absolute-local-log-pat-design.md`](../specs/2026-12-06-issue-378-run-outcome-comments-leak-absolute-local-log-pat-design.md)

## Plan inputs

- The spec above, including its `## Visual explanation`.
- Issue #378 and its triage comment.

## Global Constraints

- Outcome sentence, exactly:
  ``Run ID: <runId>. The session log is at `<reference>` in the checkout that ran Patchmill.``
- A log outside the repository root has the reference
  `<paths.runsDir>/<path relative to the runs directory>`.
- References use `/` separators.
- The guard replaces the repository root with a relative path (bare root, or
  root with only `/`: `./`) and the home directory with `~`. It replaces a root
  only between a left and a right path boundary (spec, Part 2), longer root
  first. It ignores an empty root and `/`.
- Acceptance criterion 1 is amended (spec, "Amended acceptance criterion"):
  comments contain no repository root and no home directory. Other absolute
  paths such as `/tmp/...` can stay.
- The stop summary changes in the console, `result.json`, `progress.json` and
  the web UI too. The console `Log` line and stderr messages keep absolute
  paths.
- Do not change `src/kernel/merged-cleanup.ts`.
- Edit skills only in `skills/`. Refresh `.patchmill/skills` with
  `node bin/patchmill.ts skills update`, never by hand.

## Review Focus

- A sibling directory whose name starts with the repository root name
  (`/home/u/proj-test` for root `/home/u/proj`) stays unchanged.
- A repository inside the home directory gives a relative path, not `~/...`.
- A root that occurs several times in one comment is replaced each time.
- URLs such as `https://github.com/owner/repo/pull/3` stay unchanged, also when
  the repository root is `/repo` or the home directory is `/root`.
- A root that occurs inside a longer path (`x/home/u/proj/a`) stays unchanged.
- A `repoRoot` with a trailing `/` behaves the same as one without it.

Task 2 pins each of these with a test.

---

### Task 1: Relative log reference in the outcome reason

**Files:**

- Create: `src/kernel/log-reference.ts`
- Create: `src/kernel/log-reference.test.ts`
- Modify: `src/kernel/verify.ts` (`VerifyInput`, the two `Log:` reasons)
- Modify: `src/kernel/verify.test.ts`
- Modify: `src/kernel/run-once-failures.test.ts` (the `timeout` case)
- Modify: `src/kernel/run-once.ts` (the `verifyPlanningApproval` call, near
  line 585)
- Modify: `src/kernel/run-once-failures.test.ts:597` (the provider-failure test
  asserts `/Log:/`; change it to `/The session log is at /`)
- `VerifyInput` is built only in `run-once.ts` and `verify.test.ts`. Find other
  `Log:` assertions with `rg -n "Log:" src/kernel/*.test.ts src/console`.

**Interfaces:**

- Produces:
  `logReference(input: { repoRoot: string; runsDir: string; logPath: string }): string`
- Produces: `VerifyInput` without `logPath`, with `runId: string` and
  `logReference: string`.

- [ ] **Step 1: Write the failing tests**

In `src/kernel/log-reference.test.ts`:

```ts
test("a log inside the repository gives a relative reference", () => {
  assert.equal(
    logReference({
      repoRoot: "/home/u/proj",
      runsDir: "/home/u/proj/.patchmill/runs",
      logPath: "/home/u/proj/.patchmill/runs/issue-42/r1/session-1.log",
    }),
    ".patchmill/runs/issue-42/r1/session-1.log",
  );
});

test("a log outside the repository names the runs directory setting", () => {
  assert.equal(
    logReference({
      repoRoot: "/home/u/proj",
      runsDir: "/var/patchmill/runs",
      logPath: "/var/patchmill/runs/issue-42/r1/session-1.log",
    }),
    "<paths.runsDir>/issue-42/r1/session-1.log",
  );
});
```

In `src/kernel/verify.test.ts`, change the shared `input` to
`runId: "20261119-063951-ab12"` and
`logReference: ".patchmill/runs/issue-12/20261119-063951-ab12/session-1.log"`.
Replace each `outcome.comment.includes(input.logPath)` with an assertion that
the comment includes
``Run ID: 20261119-063951-ab12. The session log is at `.patchmill/runs/issue-12/20261119-063951-ab12/session-1.log` in the checkout that ran Patchmill.``
Change the expected reason near line 400 to end with that sentence, not
`Log: ${input.logPath}`. Add the regression test:

```ts
test("an aborted session comment points to the log without an absolute path", () => {
  const outcome = verifyOutcome({
    ...input,
    result: { ok: false, reason: "Console shut down." },
    session: { exitCode: null, timedOut: false, aborted: true },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.match(
    outcome.comment,
    /The session was aborted\. Console shut down\./,
  );
  assert.ok(outcome.comment.includes(`Run ID: ${input.runId}.`));
  assert.ok(outcome.comment.includes(`\`${input.logReference}\``));
  assert.doesNotMatch(outcome.comment, /(^|[\s`(])\/[^\s/]/m);
});
```

In `src/kernel/run-once-failures.test.ts`, in the `timeout` branch near line
109, add an end-to-end check through `run-once` and the fake host (which does
not redact, so the check proves the source fix alone):

```ts
assert.match(
  issue.comments[0]!.body,
  /Run ID: \S+\. The session log is at `[^`]*session-1\.log`/,
);
assert.ok(!issue.comments[0]!.body.includes(c.repoRoot));
```

`c.repoRoot` is the fixture's absolute repository root.

- [ ] **Step 2: Run the tests to make sure they fail**

Run:
`node --test src/kernel/log-reference.test.ts src/kernel/verify.test.ts src/kernel/run-once-failures.test.ts`
Expected: FAIL (missing module, and `Log:` text in the comment).

- [ ] **Step 3: Implement**

`logReference`: compute `relative(repoRoot, logPath)`. If it does not start with
`..` and is not absolute, return it with `sep` replaced by `/`. Otherwise return
`<paths.runsDir>/` plus `relative(runsDir, logPath)` with `/` separators.

`verify.ts`: add a private `logSentence(input)` that returns the Global
Constraints sentence. Use it in place of `Log: ${input.logPath}` in both
reasons.

`run-once.ts`: pass `runId` and
`logReference: logReference({ repoRoot, runsDir: resolve(repoRoot, config.paths.runsDir), logPath: launch.logPath })`
in place of `logPath`.

- [ ] **Step 4: Run the tests to make sure they pass**

Run: `npm run check:types` and
`node --test src/kernel/log-reference.test.ts src/kernel/verify.test.ts src/kernel/run-once*.test.ts src/kernel/chat-approval*.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/kernel
git commit -m "fix(kernel): point outcome comments to a relative session log (#378)"
```

### Task 2: Redact local roots from every issue comment

**Files:**

- Create: `src/host/public-text.ts`
- Create: `src/host/public-text.test.ts`
- Modify: `src/host/github-gh.ts` (constructor, `commentIssue`)
- Modify: `src/host/forgejo-tea.ts` (constructor, `commentIssue`)
- Modify: `src/host/types.ts` (doc comment on `Host.commentIssue`)
- Modify: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`

**Interfaces:**

- Produces:
  `redactLocalPaths(text: string, roots: { repoRoot: string; home: string }): string`
- Produces: an optional `home?: string` constructor option on `GitHubHost` and
  `ForgejoHost`. The default is `os.homedir()`.

- [ ] **Step 1: Write the failing tests**

In `src/host/public-text.test.ts`, with
`roots = { repoRoot: "/home/u/proj", home: "/home/u" }`, assert each pair with
`assert.equal(redactLocalPaths(input, roots), expected)`:

| Input                                                 | Expected                                 |
| ----------------------------------------------------- | ---------------------------------------- |
| `fatal: '/home/u/proj/.worktrees/agent-1' is missing` | `fatal: '.worktrees/agent-1' is missing` |
| `cwd /home/u/proj.`                                   | `cwd ./.`                                |
| `cwd /home/u/proj`                                    | `cwd ./`                                 |
| `cwd /home/u/proj/ now`                               | `cwd ./ now`                             |
| `see /home/u/.cache/pi/x.log`                         | `see ~/.cache/pi/x.log`                  |
| `/home/u/proj-test/a and /home/u/proj/b`              | `~/proj-test/a and b`                    |
| `/home/u/proj/a /home/u/proj/b`                       | `a b`                                    |
| `https://github.com/owner/repo/pull/3`                | unchanged                                |
| `see /home/u/proj/.`                                  | `see .`                                  |
| `x/home/u/proj/a`                                     | unchanged                                |
| `/tmp/x.log`                                          | unchanged                                |

Note the second row: the sentence dot ends the root at a boundary, so the root
becomes `./` and the dot stays.

With `roots = { repoRoot: "/repo", home: "/root" }`, assert that
`PR: https://github.com/owner/repo/pull/3` and
`https://github.com/acme/root/pull/3` stay unchanged, and that `see /root/x`
becomes `see ~/x`.

Also assert: `repoRoot: "/home/u/proj/"` gives the same results as
`/home/u/proj`; `{ repoRoot: "", home: "/" }` leaves the text unchanged.

In each host test file, add a test that builds the host with
`repoRoot: "/home/u/proj", home: "/home/u"`, calls
`commentIssue(3, "Log at /home/u/proj/.patchmill/runs/x.log and /home/u/y")`,
and asserts that the body that the fake runner received is
`Log at .patchmill/runs/x.log and ~/y`. Use the existing fake runner of the file
and read the body from the `stdin` JSON (`gh`) or the `-d` JSON argument
(`tea`).

- [ ] **Step 2: Run the tests to make sure they fail**

Run:
`node --test src/host/public-text.test.ts src/host/github-gh.test.ts src/host/forgejo-tea.test.ts`
Expected: FAIL (missing module, unredacted body).

- [ ] **Step 3: Implement**

`redactLocalPaths`: normalize each root by removing a trailing `/`. Skip empty
roots and `/`. Sort the roots by length, longest first. Match the escaped root
only between these boundaries:

- left: `(?<![\w.~/-])` (start of text or a character that cannot continue a
  path or URL segment);
- right: `(?=\/|$|[^\w.-]|\.(?![\w-]))`.

Replacements:

- repository root followed by `/` and a path character (`[\w.~-]`): remove the
  root and the `/`;
- repository root at another right boundary, with or without one `/`: replace
  with `./`;
- home directory: replace the root with `~` (keep the `/` after it).

The `.` lookahead case is what lets `/home/u/proj.` (a sentence end) match while
`/home/u/proj.git` does not. Apply the roots in one pass per root, in order, so
a replaced repository path cannot match the home root again.

Adapters: store `home` from the constructor option (default `homedir()`). In
`commentIssue`, call
`redactLocalPaths(body, { repoRoot: this.repoRoot, home: this.home })` and send
the result. In `src/host/types.ts`, add a doc comment to `commentIssue`: an
adapter removes the repository root and the home directory from `body` with
`redactLocalPaths` before it posts the comment.

- [ ] **Step 4: Run the tests to make sure they pass**

Run: the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/host
git commit -m "fix(host): redact the repository root and home from comments (#378)"
```

### Task 3: Retro host text cites no absolute paths

**Files:**

- Modify: `skills/patchmill-retro/SKILL.md` (the Filing section, the paragraph
  that starts "Issue bodies and comments cite paths")
- Modify (generated): `.patchmill/skills/patchmill-retro/SKILL.md`,
  `.patchmill/skills/patchmill-skill-pack.json`

**Interfaces:** none.

The Testing Value Gate excludes a test for this skill text. The existing skill
installer tests and a direct diff verify it.

- [ ] **Step 1: Edit the skill**

Replace the paragraph with:

```markdown
Issue bodies and comments cite paths, record IDs, and short summaries. Cite a
path relative to the repository root, or with `~` for the home directory. Never
cite an absolute path: the host can be public, and an absolute path shows the
operator's user name and local checkout. Never copy raw log excerpts, tokens, or
other secrets into them.
```

- [ ] **Step 2: Refresh the installed copy**

The worktree has no `node_modules` of its own. Without one, `skills update`
reads the parent checkout's tree, which has stale `systematic-debugging` files.
First install the locked dependencies in the worktree (needs network access):

Run (in the worktree): `npm ci`

Then run: `node bin/patchmill.ts skills update` Expected:
`Skills: 4 written, ..., 0 removed`. Then run `git status --short .patchmill`.
Expected: exactly these four paths changed:

- `.patchmill/skills/patchmill-retro/SKILL.md` (this task's rule);
- `.patchmill/skills/patchmill-planning/SKILL.md` and
  `.patchmill/skills/patchmill-implementation/SKILL.md` (the pending refresh of
  the Conventional Commits paragraph from #478; the maintainer accepted it in
  this commit);
- `.patchmill/skills/patchmill-skill-pack.json`.

If any other path changes, stop and report it. Do not delete or restore files by
hand: the next `skills update` refuses to run when the manifest and the files on
disk disagree.

Run
`diff skills/patchmill-retro/SKILL.md .patchmill/skills/patchmill-retro/SKILL.md`.
Expected: no output.

- [ ] **Step 3: Commit**

```bash
git add skills/patchmill-retro/SKILL.md .patchmill/skills/patchmill-retro/SKILL.md \
  .patchmill/skills/patchmill-planning/SKILL.md \
  .patchmill/skills/patchmill-implementation/SKILL.md \
  .patchmill/skills/patchmill-skill-pack.json
git commit -m "docs(retro): cite relative or home paths in Retro host text (#378)"
```

## Verification

Run `npm test` and `npm run lint`. Both must pass. Dependencies do not change,
so the Nix build is not required.

## Visual explanation

The three tasks are independent. Task 1 removes the path at its source. Task 2
guards every comment at the host seam. Task 3 covers the Retro agent, which
writes to the host without the seam.

```mermaid
flowchart TB
  T1["Task 1<br/>logReference + verifyOutcome<br/>(src/kernel)"] --> V["npm test + lint"]
  T2["Task 2<br/>redactLocalPaths + commentIssue<br/>(src/host)"] --> V
  T3["Task 3<br/>Retro skill rule<br/>(skills/, .patchmill/skills)"] --> V
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: the spec and the plan together (no gate; the boundary is the start of
  implementation).
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision: `ecf6af9`.
- Reviewed body SHA-256: not recorded for the initial pass (earlier drafts of
  both documents).
- Survey: `verifyOutcome` (`src/kernel/verify.ts:122,167`) adds the absolute
  `launch.logPath`. `verifyPlanningApproval` and `run-once.ts` are the only
  callers. Comments leave the machine through `Host.commentIssue` (two adapters:
  `GitHubHost`, `ForgejoHost`). `FakeHost` bypasses the adapters. The Retro
  agent writes host text with `gh`/`tea` directly.
- Findings and dispositions:
  - B1 (blocker): the guard had no left boundary, so a short root matched inside
    URLs. Accepted: added a left boundary and test rows with `/repo` and `/root`
    roots.
  - B2 (blocker): the Retro agent bypasses `Host.commentIssue`. Escalated to the
    maintainer, who chose a skill rule. Accepted: spec Part 3 and plan Task 3.
  - H1 (human question): the guard narrows acceptance criterion 1. The
    maintainer accepted the narrower criterion. Recorded in "Amended acceptance
    criterion".
  - S1–S5 (suggestions): accepted. Added the `run-once-failures.test.ts:597`
    assertion, corrected the local-output description, aligned the regex, mapped
    a bare root to `./`, and added a doc comment on `Host.commentIssue`.
- Confirmation: B1, B2, H1 and S1–S5 resolved. New blocker R1: `skills update`
  also refreshes the pending #478 drift and stale files. The outcome was
  `blocked`; the maintainer ruled to accept the #478 refresh (option a). The
  documents changed, so Review 2 followed.
- Limits: the reviewer did not run `npm test`, `npm run lint` or
  `skills update`; the redaction rows were checked with a scratch
  implementation.
- Outcome: `blocked` (superseded by Review 2).

### Review 2 (combined: spec and plan)

- Scope: the spec and the plan together, after the maintainer's R1 ruling.
- Reviewer: `reviewer` agent, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision: `ecf6af9`.
- Survey: `skills update` (`src/cli/commands/skills/main.ts`) refuses when a
  manifest file is missing or changed. `installSkills` resolves packages from
  the worktree, which has no `node_modules`, so it reads the parent checkout's
  stale tree.
- Findings and dispositions:
  - R1 correction confirmed: four written paths, the `git add` list, and spec
    and plan agreement are correct. The new `see /home/u/proj/.` row is correct.
  - R2 (blocker): the stale-file recovery (delete files, rerun) makes the update
    refuse. Accepted: run `npm ci` in the worktree before the first
    `skills update`; stop and report any other changed path.
  - S1 (suggestion): say "in the worktree". Accepted.
- Confirmation: R2 and S1 resolved, no new blocker, spec and plan agree.
- Limits: the reviewer did not run `npm ci` or `skills update`; counts come from
  a read-only simulation.
- Final body SHA-256: spec
  `93b1bf25d60e3a206085f71a5503ffb07e73d40a15ab39735181399d1acb4b61`; plan
  `791b693009f9af6789933488cef5fe6b8466e28c4bce79464ac60a4a7dbb080c`. The plan
  was compared with the spec at that hash.
- Outcome: `ready`.
