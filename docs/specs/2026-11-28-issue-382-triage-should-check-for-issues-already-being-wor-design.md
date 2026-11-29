# Triage skips issues with a Linked pull request — design

Issue: [#382](https://github.com/rochecompaan/patchmill/issues/382)

## Problem

Triage sorts issues for processing. It does not look at pull requests.

`selectTriageCandidates` (`src/kernel/triage.ts`) checks only that an issue is
open and that its status is `untriaged`, or `needsInfo` with a trusted reply.
`runTriage` reads the issue and its dependencies, but it never reads pull
requests. An explicit `--issue N` run skips the status check too.

An issue can have an open pull request and still reach triage:

1. An Issue run stops with Needs Info after it opens its branch's pull request.
   Run-once, verify, and the Review wait (`src/kernel/review-wait.ts`) can all
   do this. A trusted reply then makes the issue a triage candidate.
2. A maintainer runs `patchmill triage --issue N` on an issue that is in
   progress.
3. The labels do not show the real state. For example, someone removed
   `in-progress`, or pushed an `agent/issue-N` branch for an untriaged issue.

In each case triage can label the issue ready, or change its labels in another
way, while work on it continues.

## Goal

Triage does not classify an issue that has a Linked pull request. It starts no
Pi session for that issue, changes nothing on the host, and prints why.

## Intent

The maintainer's ruling: an open pull request, and also a Needs Info label, are
clear signs that work is in progress and that the issue needs a human response.
Triage is not the correct tool for those issues. A human decides the next step,
for example a label change or an interactive run.

## Decisions

### D1. Linked pull request

A pull request is a **Linked pull request** of issue N when all of these are
true:

- Its state is `open`. Draft state does not matter.
- Its head repository is the push repository (`host.pushRepository()`). The
  comparison ignores case, as in `ownsPullRequest`
  (`src/kernel/pull-request.ts`). A null head repository does not match.
- Its head branch satisfies `isIssueBranch(N, headBranch)`
  (`src/kernel/names.ts`). This matches the Issue branch and the Planning
  branches of issue N, so implementation, spec, and plan pull requests all
  count.

The target branch does not matter. This differs from the board rule in
`associatePullRequests` (`src/web/board-projection.ts`), which also requires the
base branch. Reason: an open pull request from an `agent/issue-N` branch shows
work on the issue, whatever its target. A mistargeted pull request needs a human
too. This rule also keeps triage free of the base-branch lookup, which needs Git
(`resolveBaseBranch`, `src/kernel/facts.ts`).

Pull requests that only mention the issue, for example `Closes #N` from a human
branch, are out of scope.

### D2. Every triage mode skips

The skip applies to automatic selection, to explicit `--issue N`, and to
`--dry-run`. Status does not change the rule: an `untriaged` issue and a
`needsInfo` issue with a trusted reply are both skipped. The skip also applies
to the triage pass of `patchmill run`, because it calls `runTriage`.

A skipped issue keeps its labels, status, comments, and dependencies. Because
nothing changes, each later triage pass, including each `patchmill run` triage
interval, prints the warning again. This continues until a human changes the
labels or the pull request closes or merges.

### D3. Order of checks

`runTriage` selects candidates as it does now. If there is at least one
candidate, it then reads the open pull requests and the push repository once. It
removes each candidate that has a Linked pull request and prints a warning for
it. Then it reports the `selected` progress event with the remaining count.

So a skipped issue is not in the `issues:` total, and the progress line counts
only the issues that triage will try. With no candidate, triage reads no pull
requests.

The pull request list is read once per triage run. The existing per-issue
re-read before each session does not read it again.

### D4. Warning text

The warning uses the existing per-issue warning path on stderr:

```text
Warning: Issue #9: open pull request is linked: #12 https://example.invalid/pull/12; skipping.
```

With more than one Linked pull request, the list is in ascending number order,
separated by a comma and a space, and the noun is plural:

```text
Warning: Issue #9: open pull requests are linked: #12 <url>, #15 <url>; skipping.
```

### D5. Unreadable pull requests

If `listOpenPullRequests()` or `pushRepository()` fails, `runTriage` rejects
with `Cannot read open pull requests: <message>`. It does this before any Pi
session or host write. Triage cannot prove that a candidate is free of a Linked
pull request, so it does not guess.

`patchmill triage` prints the message and exits with code 1, as for other
errors. The Runner shell (`src/kernel/runner/shell.ts`) logs
`triage failed: ...` and continues with its pass, as it does now.

## Module design

The change has one new pure function and one call site. It adds no seam and no
adapter.

- `linkedPullRequests(issue, pullRequests, pushRepository)` in
  `src/kernel/pull-request.ts` owns rule D1. It returns the Linked pull requests
  of one issue in ascending number order. That module already owns the
  pull-request ownership rule (`ownsPullRequest`), so the new rule stays next to
  it. It reuses `ownsPullRequest` and `isIssueBranch`.
- `runTriage` in `src/kernel/triage.ts` owns D2 to D5. It uses the `host` that
  `TriageDeps` already has. `TriageDeps` does not change.
- `selectTriageCandidates` stays a pure status filter. Its callers and the web
  board do not change.

Tests use `FakeHost` (`test-support/fake-host.ts`), which already stores pull
requests and a push repository.

## Domain and architecture

This change adds a kernel selection rule. It does not change module boundaries,
host interfaces, or ADRs. The repository has no ADR directory.

The rule needs a name, so this spec adds **Linked pull request** to
`GLOSSARY.md`. Existing terms (Issue branch, Planning branch, Planning pull
request) keep their meanings.

## Frontend design

It does not apply. The change has CLI output only and no browser-visible change.

## Acceptance criteria and verification

1. Automatic triage skips an `untriaged` issue with a Linked pull request and an
   eligible `needsInfo` issue with one. It starts no Pi session for them, writes
   nothing, prints D4's warning, and still triages the other candidates.
2. `--issue N` and `--issue N --dry-run` skip an issue with a Linked pull
   request in the same way and return no outcome.
3. A pull request from another repository, a closed or merged pull request, or a
   pull request for another issue number (`agent/issue-38-…` for issue 3) does
   not cause a skip. A pull request into a non-base branch does cause a skip.
4. A failed pull request read rejects triage before any session or write.
5. The triage page (`site/src/content/docs/using-patchmill/triage.md`), the
   triage label guide (`docs/agents/triage-labels.md`), and the
   `patchmill triage` help text (`src/cli/commands/triage/main.ts`) state the
   rule.

Verification: unit tests for `linkedPullRequests`, `runTriage` tests in
`src/kernel/triage.test.ts`, then `npm test` and `npm run lint`. Criterion 5 is
document text; review and lint check it, not a test.

## Out of scope

- Pull requests linked only by a closing reference or mention.
- A prompt change that tells the triage agent about pull requests.
- Changes to run selection, the board, or label repair.

## Visual explanation

The flow below shows where the new check sits in `runTriage`.

```mermaid
flowchart TD
    A[Select candidates by status<br/>or take --issue N] --> B{Any candidate?}
    B -- no --> P[selected: 0]
    B -- yes --> C[Read open pull requests<br/>and push repository once]
    C -- read fails --> X[Reject: Cannot read open pull requests<br/>no session, no write]
    C --> D{Linked pull request?<br/>open, push repository head,<br/>agent/issue-N branch}
    D -- yes --> W[Warn and skip<br/>labels unchanged]
    D -- no --> K[Keep candidate]
    W --> P2[selected: kept count]
    K --> P2
    P2 --> S[Per-issue re-read, Pi session, apply result]
```

## Companion artifacts

- `GLOSSARY.md`: [Linked pull request](../../GLOSSARY.md)

## Planning review

### Review 1 — combined pass (spec and plan)

- Scope: this specification, with the implementation plan
  `docs/plans/2026-11-28-issue-382-triage-should-check-for-issues-already-being-wor-plan.md`.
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
  `6cc15148ebbd022c0ea9262219571d2547bb90e231423ade444b50dc6d840ef8`. No other
  change.
- Final body SHA-256:
  `92b275fa386d518ac2854fe05b58ff61eb1404f86aec91f367bc9f5a69d596a3`.
- Outcome: `ready`.
