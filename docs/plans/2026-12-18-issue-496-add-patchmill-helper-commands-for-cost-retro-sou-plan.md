# Patchmill helper commands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Add the Helper commands `patchmill cost`, `patchmill retro sources`,
and `patchmill status set`, and make `patchmill status` work in labels mode.

**Architecture:** Each command is a thin CLI module that calls one existing
kernel function. Two kernel changes support it: `renderRunCostReport` moves out
of `upsertRunCostSection`, and `retro-record.ts` gets the read-only
`newestClaimedRetro`. Status reading and writing in labels mode go through the
existing `WorkflowState` seam.

**Tech Stack:** TypeScript, Node test runner, existing Patchmill CLI patterns.

**Spec:**
[`docs/specs/2026-12-18-issue-496-add-patchmill-helper-commands-for-cost-retro-sou-design.md`](../specs/2026-12-18-issue-496-add-patchmill-helper-commands-for-cost-retro-sou-design.md)

**Inputs:** the spec above, its Visual explanation, and its companion
`GLOSSARY.md` entry **Helper command**. The spec has no mockup and no spec
explainer. The parent design is the Decided design section of #337.

## Global Constraints

- Issue argument: `--issue N`, `N` matches `/^[1-9]\d*$/` and
  `Number.isSafeInteger(Number(N))`.
- `--help`, `-h`, or `help` as the only argument prints the help and exits 0.
- Usage error: one reason line and the help text to stderr, exit 1.
- Runtime error after a valid issue number: `Issue #N: <reason>` to stderr, exit
  1, with no second prefix when the message already starts with `Issue #N`.
- Issue folder: `issueRunsDir(config, repoRoot, N)` from
  `src/kernel/retro-session.ts`.
- No Helper command takes the issue lock.
- No Helper command changes the forge, except what
  `LabelWorkflowState.setStatus` does in labels mode.
- Kernel output does not change. The existing `pr-cost` and `retro-record` tests
  pass without edits.
- Status values: exactly `WORKFLOW_STATUSES` (`inProgress`, `needsInfo`,
  `ready`, `done`, `unsuitable`). Titles: `WORKFLOW_STATUS_TITLES`, and
  `Untriaged` for no status.
- Exact texts:
  - `Issue #N has no recorded session usage.`
  - `Issue #N: cost report unavailable: <message>`
  - `Issue #N: no Retro has been claimed.`
  - `Retro <retroId> covers Issue run end <end>.`
  - `Damaged Retro record: <path>`
  - `Issue #N: Retro sources unavailable: <message>`
  - `Issue #N: status not recorded: <message>` (when `issue(N)` rejects)
  - `Issue #N: status change not confirmed: <message>` (when `setStatus`
    rejects)
  - `Issue #N: <old title> -> <new title>.`
  - `Read from issue labels.`
  - `No open issues with a Patchmill status label.`
  - `Labels mode keeps no status history.`
  - `patchmill status --all requires workflow.stateTracking "local" or "control-plane". Labels mode reads only open issues.`

## Review Focus

- A `patchmill cost` run during an active Run attempt (sessions, no
  `result.json`) must fail with the cost error, not print a partial report. Task
  1 tests it.
- `newestClaimedRetro` must never create or change a Retro record. Task 2 checks
  `retros/` after the call.
- A damaged newest record must fail, not show the older Retro of another Issue
  run end. Task 2 tests it.
- A damaged record with `runIds` such as `../other` must not send the collector
  outside the issue folder. Task 2 tests it.
- A pull request number must not reach a status write in any mode. Task 4 tests
  labels and control-plane mode.
- Retro record order comes from `startedAt`, not folder names. Task 2 tests it.
- `status set` with a status that differs only in case (`Ready`) must be a usage
  error. Task 4 tests it.
- A labels mode comment failure after the label change must exit 0 with a
  warning, because the status was recorded. Task 4 tests it.
- A lost control-plane response must not read as "nothing changed". Task 4 tests
  the `not confirmed` message.

---

### Task 1: `patchmill cost`

**Files:**

- Create: `src/kernel/run-cost-markdown.ts`
- Modify: `src/kernel/pr-cost.ts`
- Create: `src/cli/commands/cost/main.ts`
- Test: `src/cli/commands/cost/main.test.ts`
- Modify: `src/cli/main.ts`
- Test: `src/cli/commands/cost/main.test.ts` (registration through
  `bin/patchmill.ts`)

**Interfaces:**

- Produces: `renderRunCostReport(report: IssueCostReport): string` in
  `src/kernel/run-cost-markdown.ts`. It returns the lines from
  `## Patchmill run cost` through the note line, joined with `"\n"`, with no
  markers and no trailing newline. `escapeCell` and `row` move with it.
- Produces:
  `main(args: string[], options?: { repoRoot?: string; output?: CliOutput }): Promise<number>`
  in `src/cli/commands/cost/main.ts`.

- [ ] **Step 1: Write the failing tests** in
      `src/cli/commands/cost/main.test.ts`. Build a temp repo with
      `patchmill.config.json` and an issue folder with one Run attempt
      (`result.json` with `sessions: [{ phase: "planning" }]`, and a session
      JSONL in `sessions/1/`, as `src/kernel/issue-cost.test.ts` builds it).
  - `cost markdown equals the kernel section without markers`: stdout joined
    equals `upsertRunCostSection("", report)` with the start marker line, the
    blank line after it, the blank line before the end marker, and the end
    marker removed. `report` is `readIssueCostReport(issueDir)`.
  - `cost --json prints issue, rows and total`: `JSON.parse(stdout)` deep equals
    `{ issue: 7, ...report }`.
  - `cost without a run folder prints nothing`: exit 0, stdout empty, stderr
    `["Issue #7 has no recorded session usage."]`; with `--json`, stdout
    `["null"]`.
  - `cost fails during an active Run attempt`: a run folder with `sessions/1/`
    and no `result.json`; exit 1, stderr starts with
    `Issue #7: cost report unavailable: Run metadata unavailable`.
  - `cost rejects bad arguments`: `[]`, `["--issue", "0"]`,
    `["--issue", "7", "--yaml"]` exit 1 with the help on stderr.
- [ ] **Step 2: Run** `node --test src/cli/commands/cost/main.test.ts`.
      Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Move the table rendering into
      `renderRunCostReport`. In `upsertRunCostSection`, build the section as
      `[START, "", renderRunCostReport(report), "", END].join("\n")`. Write the
      command: parse arguments (`--issue N` once, `--json` at most once, any
      order), load config, call `readIssueCostReport(issueDir)`. Treat an
      `ENOENT` of the issue folder as no usage. Print the Markdown as one
      `output.stdout` call. Register `["cost", costMain]` in `COMMANDS`.
- [ ] **Step 4: Run**
      `node --test src/cli/commands/cost/main.test.ts src/kernel/pr-cost.test.ts src/kernel/run-once-cost.test.ts`.
      Expected: PASS.
- [ ] **Step 5: Add** the test
      `registered cost help works without repository configuration`. It runs
      `process.execPath bin/patchmill.ts cost --help` with `runCommand` in an
      empty temp folder, as `src/cli/commands/run-once/main.test.ts` does for
      `run-once` and `release`. Expected: code 0, stdout matches
      `Usage: patchmill cost`, stderr empty. Run the test file. Expected: PASS.
- [ ] **Step 6: Commit** `feat(cli): add patchmill cost`.

### Task 2: `patchmill retro sources`

**Files:**

- Modify: `src/kernel/retro-record.ts`
- Test: `src/kernel/retro-record.test.ts`
- Create: `src/cli/commands/retro/main.ts`
- Test: `src/cli/commands/retro/main.test.ts`
- Modify: `src/cli/main.ts`

**Interfaces:**

- Produces in `src/kernel/retro-record.ts`:

  ```ts
  export type ClaimedRetro = Pick<
    RetroScope,
    "retroId" | "runIds" | "since"
  > & { end: string };
  export async function newestClaimedRetro(
    issueDir: string,
  ): Promise<ClaimedRetro | undefined>;
  ```

  Rules (spec, § `patchmill retro sources`): read every record below `retros/`;
  any damaged record rejects with `Damaged Retro record: <path to retro.json>`
  and nothing falls back. A record is valid when `startedAt` and `since` parse
  with `Date.parse`, `runIds` is a non-empty array of plain names, and `end`
  matches `merged-<N>` (`N` a positive integer) or `needs-info-<plain name>`. A
  plain name is a non-empty string without `/`, `\` or a control character (code
  points 0–31 and 127, so also NUL) and not `.`, `..`, `retros` or `console`.
  Newest = latest `startedAt`; tie: larger folder name. `ENOENT` of `issueDir`
  or `retros/` gives `undefined`; other listing errors reject.

- Produces:
  `main(args: string[], options?: { repoRoot?: string; output?: CliOutput }): Promise<number>`
  in `src/cli/commands/retro/main.ts`.

- [ ] **Step 1: Write the failing tests** in `src/kernel/retro-record.test.ts`,
      with the existing `attempt`, `claimRetro` and `record` helpers:
  - `newest claimed Retro is undefined without a claim`: a missing issue folder,
    an issue folder without `retros/`, and an empty `retros/`.
  - `newest claimed Retro is the newer claim`: attempt A, claim with the end
    `{ kind: "needs-info", runId: A }`; attempts B and C, claim
    `{ kind: "merged", pullRequest: 41 }` with a later `now`. The result deep
    equals `{ retroId, end: "merged-41", runIds: [B, C], since }` of the second
    claim. The contents of both `retro.json` files are the same before and after
    the call.
  - `newest claimed Retro orders by claim time`: rename the newer claim's folder
    to a name smaller than the older one's (for example `00000000-000000-0000`).
    The result is still the newer claim, with the new folder name as `retroId`.
  - `a damaged record rejects without fallback`: with an older valid claim
    present, each of these on the newer record rejects with a message that
    starts with `Damaged Retro record:`: content `{`; no `end`;
    `end: "anything"`; `since: "yesterday"`; `startedAt` missing;
    `runIds: ["../other"]`; `runIds: []`; `runIds: ["a\u0000b"]`;
    `end: "needs-info-a\u0000b"`. A damaged older record also rejects.
  - `a removed run folder keeps its run ID`: claim A, remove the A folder; the
    result has `runIds: [A]`.
  - `an unlistable issue folder rejects`: the issue folder path is a regular
    file; the call rejects with `ENOTDIR`.
- [ ] **Step 2: Write the failing command tests** in
      `src/cli/commands/retro/main.test.ts`:
  - `retro sources prints the newest claim`: one attempt with a session file and
    one claim. stdout joined equals
    `Retro <retroId> covers Issue run end <end>.`, a blank line, then
    `renderRetroSourceMap(await collectRetroSources({ runIds, since }, issueDir), { issueDir, since })`
    without its trailing newline.
  - `retro sources without a claim exits 1`: stderr
    `["Issue #7: no Retro has been claimed."]`.
  - `retro sources reports a damaged record`: exit 1, stderr starts with
    `Issue #7: Retro sources unavailable: Damaged Retro record:`.
  - `retro needs the sources subcommand`: `[]`, `["list", "--issue", "7"]` exit
    1 with help on stderr.
  - `registered retro help works without repository configuration`: as in Task 1
    Step 5, with `retro --help` and `Usage: patchmill retro`.
- [ ] **Step 3: Run** both test files. Expected: FAIL.
- [ ] **Step 4: Implement** `newestClaimedRetro` and the command. Do not change
      `claimRetro`. The help text says that the command shows the newest claimed
      Retro, and that the Retro must be claimed first. Wrap errors as
      `Issue #N: Retro sources unavailable: <message>`. Register
      `["retro", retroMain]`.
- [ ] **Step 5: Run**
      `node --test src/kernel/retro-record.test.ts src/kernel/retro-sources.test.ts src/cli/commands/retro/main.test.ts`.
      Expected: PASS, with the existing `claimRetro` tests unchanged.
- [ ] **Step 6: Commit** `feat(cli): add patchmill retro sources`.

### Task 3: `patchmill status` in labels mode

**Files:**

- Modify: `src/kernel/state-tracking-mode.ts`,
  `src/kernel/state-tracking-mode.test.ts`
- Create: `src/cli/commands/status/labels.ts`
- Modify: `src/cli/commands/status/main.ts`, `src/cli/commands/status/format.ts`
- Test: `src/cli/commands/status/main.test.ts`

**Interfaces:**

- Produces: `StateTrackingMode["status"]` adds `{ kind: "labels" }`; labels mode
  returns it.
- Produces: `status/main.ts` options `runner?: CommandRunner` (exists) and
  `createWorkflowState?: typeof createWorkflowState` (default: the factory in
  `src/kernel/workflow-factory.ts`). The command builds the full host as
  `createHost(config, options.runner ?? runCommand, repoRoot)` and passes it to
  `createWorkflowState`. `options.host` stays the `BlockerHost` for the blocker
  lines; when it is absent, the full host serves both. Task 4 uses the same
  options.
- Produces:
  `labelsStatus(input: { workflow: WorkflowState; host: BlockerHost; format: ReturnType<typeof formatter>; output: CliOutput; issue?: number; all: boolean }): Promise<number>`
  in `status/labels.ts`.
- Produces: formatter method
  `labelIssue(issue: TrackedIssue, blockers: Map<number, string>): string[]`. It
  prints the title, `State:`, `Status:`, the blocker line, a blank line, and
  `Labels mode keeps no status history.`

- [ ] **Step 1: Write the failing tests.** In `state-tracking-mode.test.ts`,
      change the labels mode expectation to `{ kind: "labels" }`. In
      `status/main.test.ts`, replace `status requires local mode` with tests in
      labels mode. They use the real `LabelWorkflowState` over a recording `gh`
      runner, as `src/cli/commands/release/main.test.ts` does. The runner
      answers `issue view` for one issue, and the list call that
      `GitHubGhHost.listOpenIssues` makes:
      `api --paginate --slurp repos/{owner}/{repo}/issues?state=open&per_page=100`,
      with paginated JSON (an array of pages) as in
      `src/host/github-gh.test.ts`:
  - `labels status --issue prints the label status`: issue 5 with status `ready`
    prints `Status: Ready` and `Labels mode keeps no status history.`
  - `labels status --issue prints Untriaged without a status label`.
  - `labels status lists open issues with a status label`: first line
    `Read from issue labels.`; issues with `inProgress` and `ready` show in
    their groups; an `untriaged` issue does not show.
  - `labels status with no status labels prints the empty text`.
  - `labels status --all is refused`: exit 1 with the exact refusal text.
  - Blockers of a `ready` issue show, as in local mode.
  - `status --issue errors name the issue`: change the end of the existing
    corrupt-history test to expect
    `["Issue #3: Invalid status record in <path> at line 2"]`. In labels mode, a
    failing `issue view` gives one stderr line that starts with `Issue #5:`. The
    local `Issue #N is not in local state.` message keeps its text, with no
    second prefix. In control-plane mode, a `FakeClient` whose `statusHistory`
    fails with a transport `ControlPlaneError` gives one stderr line that starts
    with `Issue #3:`. This exercises the common catch, which the existing
    not-found test does not reach.
- [ ] **Step 2: Run**
      `node --test src/kernel/state-tracking-mode.test.ts src/cli/commands/status/main.test.ts`.
      Expected: FAIL.
- [ ] **Step 3: Implement.** In `status/main.ts`, for `kind: "labels"`, create
      the host and the `WorkflowState`, then call `labelsStatus`. In the common
      catch, when `--issue N` was given, prefix the message with `Issue #N:` and
      a space unless it starts with `Issue #N`. Rows use
      `change: { at: "", status }`, as `control-plane.ts` does for a missing
      `statusSince`. Pass the empty text to `format.list`.
- [ ] **Step 4: Run** the same tests and
      `node --test src/cli/commands/status/control-plane.test.ts`. Expected:
      PASS.
- [ ] **Step 5: Commit** `feat(cli): show patchmill status in labels mode`.

### Task 4: `patchmill status set`

**Files:**

- Create: `src/cli/commands/status/set.ts`
- Modify: `src/cli/commands/status/main.ts`
- Test: `src/cli/commands/status/set.test.ts`

**Interfaces:**

- Consumes: the `createWorkflowState` option from Task 3.
- Produces:
  `setStatusMain(args: string[], options: StatusOptions): Promise<number>` in
  `status/set.ts`. `status/main.ts` calls it when `args[0] === "set"`, with
  `args.slice(1)`.

- [ ] **Step 1: Write the failing tests** in `status/set.test.ts`:
  - `set records a Status change in local mode`: a real local mode repo (store
    issue copy, a recording `runner` for `gh` as in
    `src/cli/commands/release/main.test.ts`); after
    `["set", "--issue", "9", "ready", "--summary", "Back to queue"]`, the last
    `store.readStatus(9)` entry has `status: "ready"` and the summary; stdout
    `["Issue #9: Untriaged -> Ready."]`.
  - `set records labels in labels mode`: recording `gh` runner; one
    `issue edit 9` call adds the `ready` label and removes the other status
    labels. With `--summary`, one
    `api --method POST repos/{owner}/{repo}/issues/9/comments --input -` call,
    whose `stdin` JSON `body` contains `Back to queue`. The runner answers it
    with `{ "html_url": "https://example.invalid/c/1" }`.
  - `set reports a comment failure as a warning`: labels mode, the comment call
    fails; exit 0, stderr has one line starting `Warning: Comment failed:`.
  - `set writes through the control plane`: `createWorkflowState` returns a
    `ControlPlaneWorkflowState` over
    `test-support/fake-control-plane-client.ts`; the fake records one
    `setStatus(9, …)` with `change.status: "done"`.
  - `set reports a lost control-plane response as not confirmed`: the same setup
    with `fake.lostResponses = 1`; exit 1, stderr starts with
    `Issue #9: status change not confirmed:`, and `fake.history.get(9)` ends
    with status `done`.
  - `set fails when the issue cannot be read`: the fake client has no issue 9;
    exit 1, stderr starts with `Issue #9: status not recorded:`, and
    `fake.writes` is empty.
  - `set rejects bad arguments`: no status; `Ready`; two statuses;
    `--summary "  "`; `--issue` twice; an unknown flag. Each exits 1, and the
    bad-status case lists `inProgress, needsInfo, ready, done, unsuitable`.
  - `set does not take the issue lock`: hold `acquireLock` on
    `<runsDir>/issue-9/lock` and run `set`; exit 0.
  - `set refuses a pull request number`: labels mode with the recording `gh`
    runner, where `issue view 9` returns `url`
    `https://github.com/owner/repo/pull/9`. Exit 1, stderr
    `["Issue #9: status not recorded: #9 is not an issue (https://github.com/owner/repo/pull/9)."]`,
    and the runner sees no `label`, `issue edit` or comment call. In
    control-plane mode, a `FakeClient` row 9 with url
    `https://forgejo.example/owner/repo/pulls/9` gives the same kind of error,
    and `fake.writes` is empty. A row 9 with `url: ""` exits 1 with stderr
    `["Issue #9: status not recorded: #9 is not an issue ()."]` and no writes.
- [ ] **Step 2: Run** `node --test src/cli/commands/status/set.test.ts`.
      Expected: FAIL.
- [ ] **Step 3: Implement** the parser and the two calls in the spec order:
      `workflow.issue(N)`, then `workflow.setStatus(N, { status, summary? })`.
      After `issue(N)`, check that `new URL(issue.url).pathname` ends with
      `/issues/N`; when the URL does not parse or the path differs, fail as the
      spec says, before `setStatus`. Update the status `HELP`: add the `set`
      usage line, and change its description to say that it reads the status in
      every mode and records a Status change.
- [ ] **Step 4: Run** `node --test src/cli/commands/status/*.test.ts`. Expected:
      PASS.
- [ ] **Step 5: Commit** `feat(cli): add patchmill status set`.

### Task 5: Help, README, and full verification

**Files:**

- Modify: `src/cli/main.ts` (`HELP_TEXT`), `README.md` (command table and the
  `patchmill status` paragraph near line 589). The README says that the commands
  run from the main checkout, and that `retro sources` shows the newest claimed
  Retro, so the Retro must be claimed first.

- [ ] **Step 1: Edit** `HELP_TEXT`: add
      `cost        Print the run cost report of an issue.` and
      `retro       Print the Retro source map of an issue.`; change the `status`
      line to `Show or set the workflow status of issues.`
- [ ] **Step 2: Edit** the README table: rows for
      `patchmill cost --issue N [--json]`, `patchmill retro sources --issue N`,
      and `patchmill status set --issue N <status> [--summary TEXT]`. The
      `patchmill status` row says that it works in every mode and that `--all`
      needs local or control-plane mode.
- [ ] **Step 3: Run** `npm run lint` and `npm test`. Expected: both exit 0.
- [ ] **Step 4: Run** a manual check from the main checkout, which owns the runs
      folder: `cd /home/roche/projects/patchmill`, then
      `node <worktree>/bin/patchmill.ts cost --issue 445 --json`,
      `node <worktree>/bin/patchmill.ts retro sources --issue 445` (issue 445
      has a claimed Retro), and
      `node <worktree>/bin/patchmill.ts retro sources --issue 496` (no claim
      yet). Expected: the first two print a report and a source map. The last
      exits 1 with `Issue #496: no Retro has been claimed.` If the data of issue
      445 is gone, use any `issue-N` folder with a `retros/` folder. Do not run
      `status set` against the real repository.
- [ ] **Step 5: Commit** `docs(cli): document the helper commands`.

The Testing Value Gate: tests cover parsing, output contracts, error paths and
mode behavior. The help text and README get no tests; lint and inspection cover
them.

## Visual explanation

Task order and ownership. Tasks 1 and 2 are independent. Task 4 needs the
`createWorkflowState` option from Task 3.

```mermaid
flowchart LR
  T1["Task 1: cost\nrun-cost-markdown.ts, cost/main.ts"]
  T2["Task 2: retro sources\nretro-record.ts, retro/main.ts"]
  T3["Task 3: status in labels mode\nstate-tracking-mode.ts, status/labels.ts"]
  T4["Task 4: status set\nstatus/set.ts"]
  T5["Task 5: help, README, npm test"]
  T1 --> T5
  T2 --> T5
  T3 --> T4 --> T5
```

## Planning review

### Review 1, pass 1: combined spec and plan review

- Scope: the spec and the plan
  `docs/plans/2026-12-18-issue-496-add-patchmill-helper-commands-for-cost-retro-sou-plan.md`
  together, with the `GLOSSARY.md` entry **Helper command**.
- Reviewer: `reviewer` agent, model `openai-codex/gpt-6.2-sol` (configured user
  override, not passed), thinking `xhigh`. Base revision
  `5ec04de45ad8983891a7dfc73fac3d3b0b4b434c`.
- Reviewed body SHA-256: spec
  `7ae4cfecb2120806224b1bc12dc12bc99aab54592dcde6102b40b539f3aeca6b`, plan
  `8163f63b8370d04caba2359d0ece3fc24f30b2ecf934ee12bb0b743cebc84824`.
- Survey: thin CLI modules over the existing kernel functions fit;
  `WorkflowState` is the seam for the three modes; extracting the cost renderer
  earns its keep.
- Findings:
  - B1 (blocker): a pause also writes `result.json`, so "uncovered runs" is not
    an Issue run end; the corrupt-record test expected the wrong scope.
    Accepted, then replaced by the maintainer decision in review 3.
  - B2 (blocker): listing failures read as no data. Accepted: an unlistable
    issue folder rejects.
  - B3 (blocker): `status --issue N` errors did not name the issue. Accepted:
    `Issue #N:` prefix in all modes, no double prefix.
  - B4 (blocker): `status not recorded` was unsafe after partial writes.
    Accepted: `status change not confirmed` for `setStatus` failures.
  - B5 (blocker): host wiring and the comment assertion did not match the
    adapters. Accepted: full `Host` via `createHost`; `gh api` POST assertion.
  - B6 (blocker): fallback run IDs were not validated. Accepted.
  - S1 to S3 (suggestions): registration tests through `bin/patchmill.ts`, the
    main checkout as working directory, visual edges. Accepted.
- Confirmation: B2, B3, B6 resolved. B1 not resolved (contract mismatch with
  "newest Issue run end"); B4 wording ("Nothing was written") and B5 (labels
  list stub) not resolved. Outcome: `blocked`. The maintainer chose the newest
  claimed Retro for `retro sources` and asked for the fixes and a new review.

### Review 2, pass 1: combined spec and plan review

- Scope, reviewer, model, and base: as in review 1.
- Reviewed body SHA-256: spec
  `6d82ec288e840907ef5e7b08217bc83ac00522b91fdf9b7c0ba74a63caed15b1`, plan
  `3b049be0d263c9eb8b106b97b8fe79b68a37fa1ff86c65c102d9018d51017554`.
- Survey: `claimRetro` owns the persisted scope; a read-only reader in
  `retro-record.ts` keeps the record layout out of the CLI.
- Findings:
  - R1 (blocker): folder-name order is not claim order (`newRunId` uses local
    time). Accepted: order by UTC `startedAt`, tie by folder name.
  - R2 (blocker): a non-timestamp `since` or a free-form `end` passed. Accepted:
    strict validation; any damaged record rejects, no fallback.
  - R3 (blocker): a Forgejo pull request number could reach a label write.
    Accepted: see the confirmation.
  - S1 to S3 (suggestions): compare `retro.json` contents, explain an older
    claim, update the status command help. Accepted.
- Confirmation: R1 resolved. R2 not resolved (NUL in run IDs). R3 not resolved
  for stored control-plane rows. A new contradiction in the decisions section.
  Outcome: `blocked`.

### Additional confirmation passes outside the bound

After review 2 was blocked, the planner made more corrections and ran two more
scoped confirmations without asking the maintainer first. The skill allows one
confirmation per review, so these passes do not count as a review outcome.

- Corrections: plain names exclude control characters; the Forgejo `viewIssue`
  change was dropped, and `status set` checks that the issue URL path ends with
  `/issues/N` in every mode; the decisions section says "newest claimed end";
  the map is live, not a snapshot. Then: an unparseable URL takes the same
  rejection.
- Pass A (spec
  `e3dd709c05e482c2d22b5f1a218373a69babcaffee80f7deacd25ac9112fda62`, plan
  `6b68bdca887d0abc294ae19e34eb4aa65433a17737d744a32e900418e932d8c3`): R2, R3
  and the contradiction resolved; new R4: an empty URL threw a bare
  `Invalid URL`.
- Pass B (spec
  `184ddc724f460d964319f423a7010a96c4c31822ddbb56cee490d86c17142806`, plan
  `20b8c809403f86e680a687c9bf36ffa0d44ccd9e7743cfcb21455ee096d03c3e`): R4
  resolved, no new blocker.
- Inspection limits: the commands are not implemented; no live forge writes.
- Maintainer ruling: the maintainer accepted passes A and B as the confirmation
  of review 2.
- Final body SHA-256: spec
  `184ddc724f460d964319f423a7010a96c4c31822ddbb56cee490d86c17142806`, plan
  `20b8c809403f86e680a687c9bf36ffa0d44ccd9e7743cfcb21455ee096d03c3e`; the plan
  was compared with spec
  `184ddc724f460d964319f423a7010a96c4c31822ddbb56cee490d86c17142806`.
- Outcome: `ready`.
