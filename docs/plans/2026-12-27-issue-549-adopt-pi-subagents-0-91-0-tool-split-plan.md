# pi-subagents 0.91.0 tool split Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement
> this plan task-by-task in this session. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** Make Patchmill's instructions, session readers, and usage totals
correct for pi-subagents 0.91.0, and keep 0.90 sessions readable.

**Architecture:** One constant lists the nine tools, and contract tests tie it
to the installed package and to the instructions. `pi-usage-records.ts` learns
the child usage row and the run of each child entry. The cost reports and the
ledger recorder use a row only when no better evidence of its run exists.

**Tech Stack:** TypeScript run by Node, `node:test`, Markdown skills.

**Spec:**
[`docs/specs/2026-12-27-issue-549-adopt-pi-subagents-0-91-0-tool-split-design.md`](../specs/2026-12-27-issue-549-adopt-pi-subagents-0-91-0-tool-split-design.md)

**Inputs:** the spec, including its "Visual explanation". There is no mockup and
no spec explainer.

## Global Constraints

- pi-subagents is already 0.91.0 on the base (#547). Do not change
  `package.json`, the lock files, or `nix/package.nix`.
- Edit skills in `skills/`. Make `.patchmill/skills` with `npm run skills:sync`,
  never by hand.
- Do not change the expected values of existing 0.90 tests. Two tests change on
  purpose: the `tools:` pattern in `agent-dir.test.ts`, and the supervisor tool
  name in `controller.test.ts`.
- Do not edit `docs/specs`, `docs/plans`, `docs/mockups` of other issues, or
  `CHANGELOG.md`.
- Fixtures hold no message text: use `"…"`, as
  `test-support/fixtures/pi-usage/README.md` says.

## Review Focus

- A session that ends after the usage row and before the tool result: the child
  counts once, from the row (Tasks 5 and 6).
- One `subagent_wait` result with two runs: each child counts, although both
  have child index 0 (Task 5).
- A source recorded before this change and read again: only a child that the
  ledger does not hold is added (Task 6).
- `subagent_stop` with several IDs or a short prefix: only those runs end (Task
  4).
- A `config.json` with a removed key: `doctor` names the key and leaves the file
  unchanged (Task 3).

## Visual explanation

```text
Task 1  tool list + contract test
  ├── Task 2  envelope, Console text, skills   (uses the list in its test)
  └── Task 3  worker file and doctor checks    (uses the list)
Task 4  supervisor answers, unfinished runs    (independent)
Task 5  usage rows + cost reports
  └── Task 6  ledger recorder                  (uses the parser of Task 5)
Task 7  docs and full checks                   (after all)
```

---

### Task 1: Tool list and dependency contract

**Files:**

- Create: `src/pi/subagent-tools.ts`
- Modify: `src/cli/commands/doctor/reviewer-role.ts`,
  `src/console/subagents-client.ts:89`
- Test: `src/pi/pi-subagents-dependency-contract.test.ts`,
  `src/cli/commands/doctor/reviewer-role.test.ts`,
  `src/console/subagents-client.test.ts:32`,
  `src/console/worker-launcher.test.ts:916-937`

**Interfaces:**

- Produces: `export const SUBAGENT_TOOLS: readonly string[]`, in the order
  `subagent`, `subagent_agents`, `subagent_status`, `subagent_steer`,
  `subagent_resume`, `subagent_stop`, `subagent_wait`, `subagent_reply`,
  `subagent_workflow`.

- [ ] **Step 1: Write the failing contract test**

```ts
test("the installed pi-subagents has every tool that Patchmill uses", async () => {
  const file = join(resolvePiSubagentsPackageRoot(), "src/shared/tool-call.js");
  const { SUBAGENT_TOOL_NAMES } = (await import(pathToFileURL(file).href)) as {
    SUBAGENT_TOOL_NAMES: Set<string>;
  };
  assert.deepEqual([...SUBAGENT_TOOL_NAMES].sort(), [...SUBAGENT_TOOLS].sort());
});
```

- [ ] **Step 2:** Run
      `node --test src/pi/pi-subagents-dependency-contract.test.ts`. Expected:
      FAIL, module `subagent-tools.ts` not found. The test also needs
      `pathToFileURL` from `node:url`.
- [ ] **Step 3:** Create `src/pi/subagent-tools.ts` with the constant. Run the
      test again. Expected: PASS.
- [ ] **Step 4: Write the failing reviewer test** in `reviewer-role.test.ts`, in
      the style of "an agentOverrides tools entry fails the tools check": with
      the override `tools: ["read", "bash", "subagent_resume"]`, the check is
      not ok, `repairable` is `false`, and the message matches
      `/effective tools: .*subagent_resume/`. If the preflight itself refuses
      that override, assert its refusal message instead and keep the test.
- [ ] **Step 5:** In `reviewer-role.ts`, set `FORBIDDEN_TOOLS` to `edit`,
      `write`, and every `SUBAGENT_TOOLS` name except `subagent_wait`. A comment
      says why: a child that cannot start agents gets `subagent_wait` too.
- [ ] **Step 6:** Send `timeoutMs` in place of `maxRuntimeMs` in
      `SubagentsClient.spawnWorker`. Change the two test files to `timeoutMs`,
      including the two test titles.
- [ ] **Step 7:** Run the four test files. Expected: PASS.
- [ ] **Step 8:** Commit:
      `fix(subagents): check tool names against the installed package`

### Task 2: Instructions and skills

**Files:**

- Modify: `src/kernel/envelope.ts:179`,
  `src/kernel/fixtures/envelope-implementation.txt:61`,
  `src/kernel/fixtures/envelope-planning.txt:61`, `src/console/tools.ts:107-108`
- Modify: `skills/patchmill-implementation/SKILL.md:74-93,153-156`,
  `skills/pr-review-loop/SKILL.md:780-789`,
  `skills/pr-review-loop/references/agent-notes.md:28-48`,
  `skills/patchmill-frontend-review/SKILL.md:76`
- Generated: `.patchmill/skills/**`
- Test: `src/pi/subagent-instructions.test.ts` (create)

**Interfaces:**

- Consumes: `SUBAGENT_TOOLS` from Task 1.

- [ ] **Step 1: Write the failing test.** It reads every `.md` file below
      `skills/`, `src/kernel/envelope.ts`, `src/console/tools.ts`, and the two
      envelope fixtures. For each match of
      `/\b(bg_wait|subagents_enable|subagent_[a-z_]+)\b/g` in inline code, a
      code block, or a `.ts` or fixture file, the name must be in
      `SUBAGENT_TOOLS` or be `subagent_supervisor_request`. No file may match
      `/subagent\(\{\s*action:/`. The failure message is a list of
      `<file>: <name>`.
- [ ] **Step 2:** Run `node --test src/pi/subagent-instructions.test.ts`.
      Expected: FAIL. The list names the files above.
- [ ] **Step 3:** Change the envelope rule to
      `subagent_wait({ id, stopOnAttention: false })`, and both fixtures with
      it. In `src/console/tools.ts`, use `subagent_reply` and
      `subagent_wait({ id })`.
- [ ] **Step 4:** Change the skills with the table in the spec's "Instructions"
      section. Keep the meaning of each rule. Two rules need more than a new
      name:
  - A resume now is `subagent_resume({ id, message })`. It always returns a
    background receipt. Remove "also with `async: false`": the tool has no such
    field.
  - A stop is `subagent_stop({ ids: ["<run id>"] })`. Keep "A stop is a
    request".
- [ ] **Step 5:** Replace the model rule in `agent-notes.md` with the four rules
      in the spec's "Reviewer model" section. Keep "Put a thinking level in a
      suffix, such as `:high`. Never add `:default`."
- [ ] **Step 6:** Run `npm ci`, then `npm run skills:sync`, then
      `npm run skills:check`. Expected: the check passes.
- [ ] **Step 7:** Run
      `node --test src/pi/subagent-instructions.test.ts src/kernel/envelope.test.ts`
      and `npm run lint:md`. Expected: PASS.
- [ ] **Step 8:** Commit, with `.patchmill/skills`:
      `fix(skills): use the pi-subagents 0.91 tools`

### Task 3: Worker file and doctor checks

**Files:**

- Modify: `src/cli/commands/init/agent-dir.ts`,
  `src/cli/commands/doctor/checks.ts`, `src/cli/commands/doctor/main.ts`,
  `src/cli/main.ts:27`
- Create: `src/cli/commands/doctor/subagent-config.ts`
- Test: `src/cli/commands/init/agent-dir.test.ts:104`,
  `src/cli/commands/doctor/checks.test.ts`,
  `src/cli/commands/doctor/subagent-config.test.ts` (create)

**Interfaces:**

- Produces in `agent-dir.ts`:
  - `workerAgent(input: { repoRoot: string; agentDir: string; timeoutMinutes: number | null; skillPaths: string[] }): string`,
    the text that `provisionAgentDir` builds today. `provisionAgentDir` calls
    it.
  - `provisionWorkerAgent(input: same): Promise<"written" | "unchanged">`.
- Produces in `subagent-config.ts`:
  `checkSubagentConfig(agentDir: string): Promise<{ ok: true } | { ok: false; message: string }>`
  for an absolute `agentDir`.

- [ ] **Step 1:** Change the pattern in `agent-dir.test.ts` to
      `/^tools: read, grep, find, ls, bash, edit, write, subagent$/m`. Run the
      file. Expected: FAIL. Change `IMPLEMENTATION_TEMPLATE`. Expected: PASS.
- [ ] **Step 2: Write the failing worker tests** in `checks.test.ts`. The shared
      fixture also provisions the worker file. Cases:
  - The file from `init` (no skill paths) and the file with
    `consoleSkillPaths(config, repoRoot)` both give `pass` for the check
    `worker`.
  - A file with the old `tools:` line gives `warn`, and the message matches
    `/Stale worker: .*patchmill-implementation\.md.*--fix/`.
  - A missing file gives `warn` with `/Missing worker/`.
  - `doctor --fix` prints `[fixed] worker: wrote <path>`, then `[pass] worker:`.
    A second `--fix` prints no `[fixed]` line.
- [ ] **Step 3:** Change "doctor --fix restores only the managed reviewer". It
      now restores both managed files and still leaves `settings.json`
      unchanged. Add `worker` and `subagent config` to the ordered name list
      near line 101, directly after `reviewer`.
- [ ] **Step 4:** Implement `workerAgent`, `provisionWorkerAgent`, the `worker`
      check with severity `warn`, and the `--fix` step with the Console skill
      paths. Update the two help texts: `--fix` restores the managed reviewer
      and worker.
- [ ] **Step 5: Write the failing config tests** for
      `extensions/subagent/config.json`:
  - no file: ok; a file with only `timeoutMs`: ok;
  - `{ "waitTool": true, "toolActivation": "x" }`: not ok, and the message holds
    the path, `toolActivation`, and `waitTool`; the file bytes do not change;
  - `{`: not ok, and the message says that the JSON is invalid.
- [ ] **Step 6:** Implement `checkSubagentConfig` with the keys
      `toolActivation`, `toolDescriptionMode`, `waitTool`. Add the check
      `subagent config` with severity `fail`.
- [ ] **Step 7:** Run `node --test "src/cli/commands/**/*.test.ts"`. Expected:
      PASS.
- [ ] **Step 8:** Commit:
      `fix(doctor): repair the worker agent file for pi-subagents 0.91`

### Task 4: Supervisor answers and unfinished runs

**Files:**

- Modify: `src/console/controller.ts:264`,
  `src/kernel/unfinished-runs.ts:91-117`
- Test: `src/console/controller.test.ts:974,982,1040`,
  `src/kernel/unfinished-runs.test.ts`

- [ ] **Step 1:** Change the three tool names in `controller.test.ts` to
      `subagent_reply`. Run the file. Expected: FAIL. Change the name in
      `controller.ts`. Expected: PASS.
- [ ] **Step 2: Write the failing tests** in `unfinished-runs.test.ts`. Give the
      helpers `receipt` and `waited` an optional tool name; the default stays
      the 0.90 name.
  - "subagent_wait completion finishes a run": result `[]`.
  - "subagent_resume starts a run with the agent it resumes": launch `first`
    with agent `reviewer`, notify `first`, then a `subagent_resume` call
    `{ id: "first" }` with receipt `RUN`. Result
    `[{ runId: RUN, agent: "reviewer" }]`.
  - "subagent_stop ends the runs that its ids name": runs `aaaa1111`,
    `bbbb2222`, and `cccc3333`; stop `{ ids: ["aaaa1111", "bbbb"] }`. Result:
    only `cccc3333`.
  - "a paused run is not running": stop `{ ids: [RUN], interrupt: true }`.
    Result `[]`.
  - "a failed subagent_stop ends nothing": the same stop with `isError: true`.
    The run stays.
  - "a stop of one child or a drain ends no run": `{ ids: [RUN], childId: "c" }`
    and `{ ids: [RUN], drain: true }`. The run stays in both cases.
- [ ] **Step 3:** Implement. An empty string in `ids` names no run. Keep the
      0.90 branches.
- [ ] **Step 4:** Run both files and
      `node --test src/kernel/run-once-failures.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit:
      `fix(console): follow the 0.91 reply, wait, stop and resume tools`

### Task 5: Usage rows and cost reports

**Files:**

- Modify: `src/kernel/pi-usage-records.ts`, `src/kernel/pi-cost.ts`
- Create: `test-support/fixtures/pi-usage-0.91/` with a `README.md`
- Test: `src/kernel/pi-cost-0.91.test.ts` (create),
  `src/kernel/pi-usage-records.test.ts`, `src/kernel/issue-cost.test.ts`

**Interfaces:**

- Produces in `pi-usage-records.ts`:
  - `childUsageRow(record: unknown): { runId?: string } | undefined`. It is
    defined only for `type: "usage"` with `kind: "subagent"`. `runId` is the
    last space-separated word of `note`.
  - `ParsedRecord.children[].run?: { id: string; index: number }`. `id` is the
    delivery ID of the spec.
    `children[].attribution?: { id: string; known: boolean }` is the attribution
    ID, and whether the entry has a provider.
  - `ParsedRecord.childRuns: string[]`, the attribution IDs of child entries
    that have a `usage` key.
  - `ParsedRecord.childRows: { record: PiUsageRecord; runId?: string }[]`. A
    child usage row is no longer in `own`.
  - `UsageCandidate.kind` also has `"row"`, with `runId` when known.
    `UsageCandidate.childRunId?: string` is the attribution ID of a `child`
    candidate. It is set only when it is known and differs from `runId`, so the
    candidates of 0.90 completions keep their exact shape. For kind `child`,
    `runId` stays the completion's run ID only.
- The private tool set becomes `subagent`, `subagent_wait`, `subagent_resume`,
  `subagent_workflow`, `bg_wait`. `asyncLaunch` accepts `subagent`,
  `subagent_resume`, and `subagent_workflow`.

- [ ] **Step 1: Cut the fixtures** from `.patchmill/runs/issue-336/` in the main
      checkout, `/home/roche/projects/patchmill`. Read them only. Keep IDs,
      timestamps, models, usage, and the `details` fields that the parser reads.
      The README names the source file and line of each row.
  - `background/session.jsonl`: header, one parent reply (it is unpriced: its
    cost is 0), and the launch, usage row, and `subagent_wait` result of run
    `4c13c2ef-…` (lines 94, 97, 98 of
    `20261226-112634-1876/sessions/2/session.jsonl`).
  - `foreground/2026-12-26T09-17-41-530Z_….jsonl`: the two usage rows and the
    two `subagent` results from the issue's Console log.
- [ ] **Step 2: Write the failing cost tests.** Each one compares the
      `[model, costUsd]` list from `readSessionUsage` with the children:
  - background: `gpt-6.3-astra` once, $1.0810712, with the parent file named
    `session.jsonl`;
  - foreground: each child once;
  - child files below the directory, at `<dir>/<runId>/run-0/session.jsonl`:
    only the files count;
  - the wait result removed: the row counts once;
  - the same completion in a second wait result with another entry ID: counts
    once;
  - the second wait result has more usage, with a row for the increase: the
    second entry counts, and nothing else;
  - a completion `R` whose child has `runId: "C"`, with a row for `C`: counts
    once;
  - one wait result with two runs, both with child index 0 and the same usage:
    counts two;
  - a row without `note`: counts;
  - the real directory shape, with `<dir>/<runId>/run-0/session.jsonl` and
    `<dir>/subagent-artifacts/<runId>_reviewer_0_transcript.jsonl`, and the
    result removed: only the child session counts;
  - the same without the child session: the row counts, and the transcript does
    not;
  - the real directory shape again, with the transcript in
    `<dir>/<parent>/run-0/subagent-artifacts/`: only the child session counts;
  - only the transcript: it counts.

  "The wait result removed", "a row without `note`", and "only the transcript"
  already pass on the base. They keep the fallback; the others must fail first.

  Add two tests to `src/kernel/issue-cost.test.ts`, each with two Run attempts:
  the row without its result and then the result, and the reverse order. The
  child is charged once. A third case has two parallel children with one run ID
  in the second attempt's result, and nothing in the first: both are charged.

- [ ] **Step 3:** Run `node --test src/kernel/pi-cost-0.91.test.ts`. Expected:
      FAIL, with double or missing children.
- [ ] **Step 4:** Implement the parser changes, then `readSessionUsage`. A row
      is skipped when its run is in the `childRuns` of any walked file, or is a
      folder name in the `relative` path of any walked file. A child with `run`
      also gets the key `JSON.stringify(["run", id, index])` in `seen`. Add that
      key also when the child is skipped as covered. Within one call, the last
      entry with a key counts: find it before the loop that fills `seen`. A key
      from an earlier call still wins.

  Transcripts: a walked file whose `relative` path matches
  `subagent-artifacts/<runId>_…_transcript.jsonl`, at the top or below any
  folder, is also skipped when `<runId>` is in `childRuns`, in the run IDs of
  the rows, or a folder name of a walked file.

  Later sessions: take a copy of the run keys in `seen` when the call starts.
  Compare only with this copy. Counted rows add `["row-run", id]`. Counted or
  covered child entries add `["child-run", id]`. `id` is the attribution ID. A
  row is skipped when the copy has either key of its ID. An entry with a
  provider is skipped when the copy has `["row-run", id]`.

- [ ] **Step 5:** In `matchesFile`, a file whose `relative` is exactly
      `session.jsonl` matches only its full path. Add the reason as a comment.
- [ ] **Step 6:** Add unit tests for `childUsageRow` and for `usageCandidates`
      with kind `row` in `pi-usage-records.test.ts`. Run
      `node --test "src/kernel/pi-*.test.ts" src/kernel/retro-sources.test.ts src/kernel/issue-cost.test.ts`.
      Expected: PASS, with no change to 0.90 expectations.
- [ ] **Step 7: Check the real run.** Print the `gpt-6.3-astra` sum of
      `readSessionUsage` for `.patchmill/runs/issue-336/console` and for
      `.patchmill/runs/issue-336/20261226-112634-1876/sessions/2`. Expected:
      $4.0156 and $2.8677.
- [ ] **Step 8:** Commit: `fix(cost): count each 0.91 subagent child once`

### Task 6: Ledger recorder

**Files:**

- Modify: `src/usage/session-file.ts`, `src/usage/evidence.ts`,
  `src/usage/recorder.ts`, `src/usage/ledger-index.ts`
- Test: `src/usage/recorder-0.91.test.ts` (create)

**Interfaces:**

- Consumes: the `row` candidate and `childRunId` from Task 5, and the 0.91
  fixtures.
- Produces:
  - `UsageFact.origin?: { runId?: string; attributed: boolean; oldKeys: string[] }`,
    in memory only, as `line` is. It is set on the facts of the `completion` and
    `rows` forms. `runId` is the attribution ID. `attributed` is true when the
    child has a provider, and always for a row.
  - `oldKeys` are the keys that the code on the base gives to the same usage:
    identity `[<session file>, <entry>, null]`. For an attributed child and for
    a row, they are the keys of the rows with that attribution ID. For another
    child, they are the keys of each tool result in the source that returns its
    run.
  - `FileRead.rows: Map<string, Sink>`: attribution ID to the facts and faults
    of its rows, with key file `async/<id>/rows` and the entry ID of the row.
  - `AsyncForms.rows?: Sink`.
  - `LedgerIndex.holds(source: string, key: string): boolean`: true when the
    ledger holds a `usage.recorded` event of the source with this key.
  - `LedgerIndex.rowHolders(runId: string): ReadonlySet<string>`: the sources
    with an `async/<runId>/rows` fact. `AsyncFormName`, `heldForm`, and
    `heldElsewhere` stay as they are: `rows` is not a form for them.

- [ ] **Step 1: Write the failing recorder tests.** Each one builds a Run
      attempt from the 0.91 fixtures and reads the `usage.recorded` events:
  - background: one child fact, with file `async/<runId>/completion`, provider
    `openai-codex`, model `gpt-6.3-astra`;
  - foreground: one fact for each child entry, and none from its row;
  - the wait result removed: one fact with file `async/<runId>/rows`, and no
    `async-usage-not-found` skip;
  - the same, then a second Run attempt that has the wait result, with a new
    recorder on the same ledger: the whole ledger holds the child once;
  - the same with a row for `C`, and then a completion `R` with the children `C`
    and `D`: the whole ledger holds `C` once and `D` once, and a third read adds
    no event;
  - the same again, but both reads are of one source that grew;
  - a ledger that holds the row fact under its old key: a new read adds no
    event;
  - a wait result with one child with a model and one without, and a ledger that
    holds the row and the rest on the tool result under their old keys: a new
    read adds no event;
  - the same source without its row, as the planning projection makes it, and a
    ledger that holds only the rest on the tool result: a new read adds the
    child with a model once, and a third read adds no event;
  - one wait result with two completions, where only one child has no model, and
    a ledger that holds only the rest: both children with a model are added;
  - a ledger that holds the `completion` form: a new read adds no event;
  - a second Run attempt with the same completion and a new row ID: adds no
    event;
  - a completion `R` whose child has `runId: "C"`, with a row for `C`: one fact,
    in the `completion` form of `R`;
  - a child without a model in the completion, with its usage on the tool
    result, and an empty ledger: counts once as a child, and the aggregate does
    not count;
  - a row with broken usage: one `usage.faulted` event without the wait result,
    and none with it.

  Seed the old facts with the literal key format that `session-file.ts` has on
  the base, not with a helper that this task changes.

- [ ] **Step 2:** Run `node --test src/usage/recorder-0.91.test.ts`. Expected:
      FAIL.
- [ ] **Step 3: Implement `readFileRows`.** First collect the attribution IDs of
      the direct child entries in the file, without the rows that a fork copied.
      Then, for a row candidate:
  - without a run ID: a fact in the main sink, with the identity of kind `own`;
  - with a run that a direct child entry names: nothing;
  - in a recovered child file (`input.keyFile` is set), where a completion child
    counts directly: nothing if any child entry names the run, else a fact in
    the main sink;
  - otherwise: a fact in `rows` for that run.
- [ ] **Step 4: Implement `evidence.ts`.** Join the `rows` of all files of the
      source for each attribution ID, and set the `oldKeys`. Rows go to
      `AsyncForms.rows` of the form with that `asyncId`; add the form when it is
      missing. Leave them out when a completion of the source has a child with
      that attribution ID, but still use their old keys. A launch with rows
      gives no skip and no Console `unreadable` fault.
- [ ] **Step 5: Implement `choose`:**

```ts
if (index.heldElsewhere(source.key, forms.asyncId)) continue;
const held = index.heldForm(source.key, forms.asyncId);
const rowsHeld =
  index.rowHolders(forms.asyncId).size > 0 ||
  (forms.rows?.facts.some(oldKeyHeld) ?? false);
const form = held
  ? forms[held]
  : (forms.completion ?? (rowsHeld ? forms.rows : (forms.file ?? forms.rows)));
```

`oldKeyHeld(fact)` is true when `index.holds` finds one of
`fact.origin.oldKeys`. When `form` is missing, a held form gives the
`held-form-missing` skip as today. From the chosen facts, leave out each fact
with an `origin` for which one of these is true:

- `oldKeyHeld(fact)`;
- the fact is from the completion, `origin.attributed` is true, and
  `rowHolders(origin.runId)` is not empty;
- the fact is from `rows`, and `rowHolders(origin.runId)` has another source.

The faults of the chosen form stay.

- [ ] **Step 6:** Run `node --test "src/usage/*.test.ts"`. Expected: PASS, with
      no change to `recorder.test.ts` or `evidence.test.ts`.
- [ ] **Step 7:** Commit: `fix(usage): record each 0.91 subagent child once`

### Task 7: Documents and full checks

**Files:**

- Modify: `site/src/content/docs/guides/pi-and-subagents.md` ("Readiness"),
  `site/src/content/docs/reference/environment-and-config.md:87-98`,
  `README.md:416`

- [ ] **Step 1:** Say that `doctor --fix` also restores the implementation
      worker file, and that `doctor` fails when the pi-subagents `config.json`
      has a removed key.
- [ ] **Step 2:** Run
      `git grep -nE 'bg_wait|subagent_supervisor|subagents_enable|subagent\(\{ *action' -- ':!CHANGELOG.md' ':!docs'`.
      Expected: only the 0.90 branches in `src/kernel/pi-usage-records.ts` and
      `src/kernel/unfinished-runs.ts`, `subagent_supervisor_request` in
      `src/console/extension.ts`, the test of Task 2, and tests and fixtures of
      0.90 sessions or of stalled commands.
- [ ] **Step 3:** Run `npm test`, `npm run lint`, `npm run skills:check`,
      `nix build --accept-flake-config --no-link .#patchmill`, and
      `nix flake check --accept-flake-config`. Expected: all pass. Report a
      failure that also occurs on the base as such.
- [ ] **Step 4:** Commit: `docs(doctor): describe the worker and config checks`
- [ ] **Step 5:** In the pull request body, say that #547 is already merged, so
      there is no pull request to close, and that ledger facts recorded twice
      before this change stay.

## Planning review

### Review 1

- **Scope:** the specification and the implementation plan of issue #549,
  together.
- **Reviewer:** agent `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking
  `medium`, the configured model. Base revision
  `4cb011ba3d687667ae02a6dcdca70973a07a6d97`.
- **Reviewed body SHA-256:** specification
  `a88a3352d6165f9d27436bd0868c3861afdd7424c822003d9a8d047b66836040`, plan
  `8ca9579553aa815ab7035b579cc93fc968314783d4b82ff000cb5a8cdba412ec`.
- **Survey:** module ownership is sound, and no new adapter is needed. The
  dependency state, the row format, and the #336 costs were confirmed.
- **Findings:**
  - B1, one run ID for two purposes: accepted. Delivery ID and attribution ID.
  - B2, a row does not show ownership to a later attempt: accepted. The `rows`
    form.
  - B3, old usage on the tool result is not considered: accepted. Old keys.
  - B4, partial and repeated evidence: accepted for cost reports (the last entry
    counts). For the ledger, a known limit: facts cannot change. Partial
    coverage of one result: rejected, because `attributeChildUsage` writes a row
    only for a child whose entry has usage in the same result.
  - B5, conflict with an exact 0.90 test: accepted. `childRunId` only when it
    differs.
  - B6, no Nix build: accepted.
  - S1 to S4: accepted.
- **Confirmation:** B1, B4, B5, and B6 resolved. B2 and B3 remained: ownership
  was checked for each run and not for each child. Body SHA-256 then:
  specification
  `49e1902e8be645f9bf3acd201b72f9dce6ae3b44a3905303e33341f1602f1fca`, plan
  `3d7f0e1471afc06b166850e2f95c38b464c858c9e3660c8a588e548199c79018`.
- **Inspection limits:** read-only. No tests, builds, or real ledger.
- **Outcome:** `blocked`. The maintainer decided to fix both findings. The
  ledger rule now checks each child, and a new review followed.

### Review 2

- **Scope, reviewer, and base revision:** as in review 1.
- **Reviewed body SHA-256:** specification
  `780ade70a010999607189cc9493397356053ba14af9f345b97b128ed62093daf`, plan
  `10311c266347b4bd17da417a72cac276c6b4a22a584554508494eea83a6fd582`.
- **Survey:** the ledger rule for each child closes the two open findings of
  review 1 in the traced cases. Both visual explanations agree with the text.
- **Findings:**
  - B1, a transcript counts when its tool result is missing: accepted. The file
    name identifies the transcript.
  - B2, the cost report has no link between a row and a later result: accepted.
    Run keys in `seen`.
  - S1, some tests already pass on the base: accepted. The plan names them.
  - S2, "all nine tools" is only the default: accepted.
- **Confirmation:** all four resolved, no blocker. One new suggestion, S3, name
  nested transcript folders: accepted. The plan got one phrase and one test case
  for it after the confirmation.
- **Inspection limits:** read-only. No tests or builds. Not each upstream mode
  was examined.
- **Final body SHA-256:** specification
  `b9c58a9092b5c35dc8c0ee70957ca76c4212d6fa832841e50c618134cf71800a`, plan
  `ee3e09e8936ef8215c4a5fec324394a8113527787a08c8c7c764ea8bc0ec6762`.
- **Outcome:** `ready`.
