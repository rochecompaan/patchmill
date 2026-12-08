# Set up new issue worktrees with a setup hook

Issue: [#448](https://github.com/rochecompaan/patchmill/issues/448)

## Intent

Agents must be able to run the repository checks in the issue worktree itself.
Today a new issue worktree has no `node_modules`. This causes two problems:

1. Agents cannot run `npm test` or `npm run lint` until they install the
   dependencies. In #440 the planning reviewer copied the main checkout's
   modules into a scratch copy, and the worker ran `npm ci` first.
2. Node tools in the worktree resolve packages from the parent checkout's
   `node_modules`, because `.worktrees/` is inside the main checkout. In #378,
   `patchmill skills update` read a stale `superpowers` package from the parent
   and almost installed five extra files.

After this change, Patchmill runs a configured setup hook in the issue worktree
before the first phase session uses it. The envelope tells the agent the result.
If the hook fails, the run continues. The agent finds the cause, fixes it, and
runs the hook again before it runs checks.

## Current behavior

- `provisionWorkspace` (`src/kernel/facts.ts`) is the only place that creates an
  issue worktree. It calls `KernelGit.ensureWorktree` (`src/kernel/git.ts`),
  which runs `git worktree add` and returns `"created"` or `"existing"`. No
  setup step follows.
- `runOneIssue` in `src/kernel/run-once.ts` calls `provisionWorkspace` at the
  start of each loop pass, so one Run attempt can provision the same worktree
  several times.
- `preparePhasePrompt` (`src/kernel/interactive-loop.ts`) renders the envelope
  with `renderRunEnvelope` (`src/kernel/envelope.ts`) for interactive and
  unattended planning and implementation sessions, including Conflict
  resolution.
- `patchmill.config.json` has an optional top-level `cleanupHook`: a path to a
  Bash script that Patchmill runs as `bash <script>` from the implementation
  worktree after a merge (`src/kernel/merged-cleanup.ts`). There is no setup
  counterpart.
- An ignored `node_modules` does not block `git worktree remove`. Merged cleanup
  stays correct when the worktree has installed dependencies.

## Goals

- A configured setup hook runs in each issue worktree before the first phase
  session in that worktree.
- The hook runs once per worktree after it succeeds. Later Run attempts do not
  reinstall the dependencies.
- A failed hook does not stop the run. The agent gets the reason and the log
  path, and the instruction to fix the cause and run the hook again.
- Planning and implementation envelopes state the setup result when a hook is
  configured.
- This repository configures a hook that runs `npm ci`.

## Non-goals

- No setup for the main checkout, for triage, for Selection, or for a Retro.
  These sessions do not run in an issue worktree.
- No dependency refresh when the base branch changes the lockfile after the
  setup. The agent runs the hook again if it needs to.
- No new timeout setting. The hook uses the existing Command timeout limits.
- No change to the `cleanupHook` behavior.

## Anti-goals

- The setup must not hide a failure. A run that continues after a failure must
  tell the agent clearly.
- The setup must not make agents borrow dependencies from another checkout.

## Approaches

1. **A setup hook script, like `cleanupHook` (chosen).** A top-level `setupHook`
   names a Bash script in the repository. Patchmill runs `bash <script>` from
   the worktree root. It mirrors the existing hook, so the configuration and the
   documentation stay consistent, and a repository can put several steps in one
   script.
2. **An inline command string, for example `"npm ci"`.** This is shorter for one
   command. It adds a second way to configure a hook, and it needs shell parsing
   or an argument array.
3. **An envelope instruction only.** Patchmill tells each agent to install the
   dependencies. Every session and reviewer then repeats the install or borrows
   modules, which is the current problem.

For a failed hook, the maintainer chose **continue and let the agent fix it**
over **stop the run as `needs-info`**. A network failure or a lockfile problem
then does not stop unattended work, and an agent can often fix the cause.

## Design

### Configuration

`PatchmillConfig` gets an optional top-level `setupHook?: string`
(`src/config/config.ts`). The schema entry is
`{ path: "setupHook", kind: "string" }`. Omission means no hook.

- A non-string value fails with `Invalid type for setupHook`, as for
  `cleanupHook`.
- An empty or whitespace-only string fails with
  `Invalid value for setupHook: use a script path, or omit it`.

This repository adds `scripts/setup-worktree.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
npm ci
```

and sets `"setupHook": "scripts/setup-worktree.sh"` in `patchmill.config.json`.

### The Worktree setup module

A new module `src/kernel/worktree-setup.ts` owns the setup behavior. Its
interface:

```ts
export type WorktreeSetup =
  | { status: "succeeded"; hook: string }
  | { status: "failed"; hook: string; reason: string; logPath: string };

export type WorktreeSetupDeps = {
  runner: CommandRunner;
  hook: string;
  /** 0 means no timeout. */
  timeoutMinutes: number;
  /** The log file of this Run attempt. */
  logPath: string;
  signal?: AbortSignal;
  report: (line: string) => Promise<void>;
};

export function createWorktreeSetup(deps: WorktreeSetupDeps): {
  ensure(worktree: string): Promise<WorktreeSetup>;
};
```

`ensure(worktree)` does these steps:

1. If this instance already has a result for `worktree`, it returns that result.
   A failed hook therefore runs once per Run attempt, not once per loop pass.
2. It finds the marker path with
   `git -C <worktree> rev-parse --git-path patchmill-setup.json`. For a linked
   worktree, Git puts this file in the worktree's admin directory, for example
   `.git/worktrees/<name>/patchmill-setup.json`. The file is not in the working
   tree, so it never shows in `git status`. `git worktree remove` and
   `git worktree prune` delete it with the worktree.
3. If the marker exists and its `hook` equals `deps.hook`, it returns
   `{ status: "succeeded" }` without running the hook. A marker that is not
   valid JSON, or that has no `hook` string, counts as absent, so the hook runs
   again.
4. Otherwise it reports `Worktree setup: running bash <hook>`. It runs
   `bash <hook>` with `cwd` set to the worktree. The script path is relative to
   the worktree root, so the script comes from the checked-out branch.
5. It appends the worktree path, the command, the exit code, stdout, and stderr
   to `deps.logPath`.
6. On exit code 0 it writes the marker `{ "version": 1, "hook": "<hook>" }`,
   reports `Worktree setup: done`, and returns `succeeded`.
7. On a non-zero exit code, a missing script, or a timeout, it writes no marker,
   reports `Worktree setup failed: <reason>. Log: <logPath>`, and returns
   `failed`. The reason is `exit code N` or `timed out after N minutes`.
8. If `deps.signal` aborts during the hook, `ensure` throws. The run then pauses
   or stops through the existing abort path.

Callers need to know:

- **Ordering.** Call `ensure` after `provisionWorkspace` and before the session
  prompt is rendered.
- **Errors.** A hook failure is a result, not an exception. Only an abort or an
  error in Patchmill's own file or Git access throws.
- **Configuration.** The hook path changes the marker. A new path runs the hook
  again in each worktree.
- **Performance.** The first call in a new worktree takes as long as the hook,
  for example one `npm ci`. Later calls cost one `git rev-parse` and one file
  read.

Hidden details: the marker file name and format, the Git admin-directory lookup,
the timeout signal, the process-group kill, and the log format.

### Timeout

The hook gets the Command timeout cap, `pi.maxCommandTimeoutMinutes`. If that is
0, it gets `pi.commandTimeoutMinutes`. If both are 0, it has no timeout. An
agent that ran the same command itself would get the same limit. The module
combines the timeout with the run's abort signal (`AbortSignal.any`). Only the
run signal makes `ensure` throw. A timeout is a failed result.

The hook must stop completely on a timeout or a stop request. Today `runCommand`
(`src/process/command.ts`) kills only the process that it spawned, and it
resolves on the `close` event. A grandchild such as `npm`, started by `bash`,
keeps the output pipes open, so `runCommand` waits until that grandchild exits.
A hung `npm ci` would then block the run with no limit.

To fix this, `CommandRunOptions` gets `processGroup?: boolean`. When it is true,
`runCommand` spawns the command with `detached: true`, so the command leads a
new process group. It does not pass the signal to `spawn`. When the signal
aborts, it sends `SIGKILL` to the whole group (`process.kill(-pid, "SIGKILL")`)
and resolves with code `-1`. The setup module always sets `processGroup: true`.
Other callers keep the current behavior.

After a timeout, `node_modules` can be partly installed. The envelope tells the
agent to run the hook again, and `npm ci` removes `node_modules` first.

Interactive console runs do not pass a run signal (`src/console/start.ts`). In a
console run, only the timeout bounds the hook. A console shutdown during setup
waits for the hook to end or to time out.

### Git hooks in issue worktrees

In this repository, `npm ci` runs the `prepare` script (`husky`). It creates
`.husky/_` in the worktree, and `core.hooksPath` is `.husky/_` in the shared Git
configuration. Today new issue worktrees have no `.husky/_`, so agent commits
run no Git hooks. After this change, each agent commit in an issue worktree runs
the pre-commit hook: `lint-staged`, with Prettier and `eslint --max-warnings=0`.
An ESLint error stops the commit, and the agent must fix it. The maintainer
chose this: agent commits get the same checks as human commits. The hook does
not use `--ignore-scripts`.

### Run-once wiring

`runOneIssue` (`src/kernel/run-once.ts`) creates one `WorktreeSetup` instance
per Run attempt when `config.setupHook` is set. It uses `deps.runner`, the log
path `<runDir>/worktree-setup.log`, the run signal, and `progressOutput` for the
reports.

Before each phase session, after the phase decision and before
`preparePhasePrompt`, `runOneIssue` calls `ensure(facts.worktree)`. A gate stop,
a review wait, or another stop without a session does not run the hook.
`preparePhasePrompt` gets the result as a new optional argument and passes it to
`renderRunEnvelope`.

The hook runs in interactive and unattended runs, and before Conflict resolution
sessions. A planning branch worktree and an implementation worktree are separate
worktrees, so each gets its own setup.

An existing worktree from before this change has no marker. Its next phase
session runs the hook once. This is intended: it fixes worktrees that exist now.

### Envelope fact

`RunEnvelopeInput` gets `worktreeSetup?: WorktreeSetup`. The run envelope adds a
`Worktree setup` fact line after the Command timeout lines. Without a configured
hook there is no line. The texts are:

- Succeeded:
  ``- Worktree setup: Patchmill ran `bash <hook>` in this worktree. Run the repository checks here. Do not use dependencies from another checkout.``
- Failed:
  ``- Worktree setup: `bash <hook>` failed in this worktree (<reason>). Log: <logPath>. Before you run checks, find the cause, fix it, and run `bash <hook>` in this worktree again until it succeeds. Do not use dependencies from another checkout. Commit a fix only when it belongs to this issue. Otherwise, give the cause and your fix in your result summary.``

Each line is one line in the envelope. The fact appears in planning and
implementation envelopes, interactive and unattended. Planning review and
implementation review subagents run in the same worktree, so they get the
installed dependencies too.

### Documentation

- `site/src/content/docs/getting-started/configuration.md`: a `Setup hook`
  section next to `Cleanup hook`. It covers the type, path resolution, when the
  hook runs, the marker, the timeout, the failure behavior, and the log path.
- `site/src/content/docs/reference/environment-and-config.md`: name `setupHook`
  in the list of options and add `worktree-setup.log` to the run records.
- `GLOSSARY.md`: **Setup hook** is added with this spec.

## Domain and architecture

This change adds one deep kernel module with a small interface and one
configuration key. It does not change a context boundary. This is a
single-context repository (`docs/agents/domain.md`). No ADR applies, and the
choice is easy to reverse, so no new ADR is needed. The new term is **Setup
hook**. The glossary entry:

> **Setup hook**: An optional Bash script in the repository that Patchmill runs
> once in each issue worktree before the first phase session there, to install
> dependencies. A failure does not stop the run; the envelope tells the agent to
> fix it. _Avoid_: setup command, install step

Seams: the module takes a `CommandRunner` as a parameter, as `KernelGit` and
merged cleanup do. Tests use real Git and real Bash scripts in a temporary
repository, through `runCommand`. No new adapter is needed.

## Frontend design

Frontend design does not apply. The change has no browser-visible part.

## Proof

- `src/kernel/worktree-setup.test.ts`, with a temporary repository and a linked
  worktree:
  - A successful hook writes the marker, and a second Run attempt (a new
    instance) does not run the hook again.
  - A failing hook returns `failed` with the exit code, writes no marker, and
    puts the output in the log. A second `ensure` in the same instance does not
    run it again. A new instance runs it again.
  - A missing script returns `failed`.
  - A hook that starts a long child process (for example `sleep 30 &` then
    `wait`) and runs past the timeout returns `failed` with
    `timed out after N minutes` within a few seconds of the timeout.
  - A run abort during such a hook makes `ensure` reject within a few seconds,
    and writes no marker.
  - A corrupt marker counts as absent.
  - A changed hook path runs the hook again.
  - The marker is not in `git status --porcelain` of the worktree.
- `src/process/command.test.ts`: with `processGroup: true`, an abort kills a
  grandchild that holds the output pipes, and `runCommand` resolves with code
  `-1` within a few seconds.
- `src/config/config.test.ts`: the type error and the empty-string error.
- `src/kernel/envelope.test.ts`: the succeeded line, the failed line, and no
  line without a setup result.
- A run-once test: with `setupHook` set, the hook runs before the first session,
  the prompt has the fact, and a failing hook does not stop the run.

## Companion artifacts

- `GLOSSARY.md`: [Setup hook](../../GLOSSARY.md), added with this spec.

## Visual explanation

```mermaid
flowchart TD
    A[runOneIssue loop pass] --> B[provisionWorkspace]
    B --> C{phase session next?}
    C -- no --> S[stop or wait, no setup]
    C -- yes --> D{setupHook set?}
    D -- no --> P[render envelope, no setup line]
    D -- yes --> E{result cached in this Run attempt?}
    E -- yes --> P2[render envelope with result]
    E -- no --> F{marker in Git admin dir<br/>with same hook?}
    F -- yes --> OK[succeeded]
    F -- no --> G[bash hook in worktree<br/>with Command timeout cap]
    G -- exit 0 --> M[write marker] --> OK
    G -- fail or timeout --> X[failed: reason + log path]
    OK --> P2
    X --> P2
    P2 --> L[launch phase session]
    X -. envelope .-> Y[agent fixes cause,<br/>runs hook again]
```

## Planning review

### Pass 1: combined spec and plan review

- **Scope:** this spec, combined with
  `docs/plans/2026-12-08-issue-448-new-issue-worktrees-have-no-node-modules-so-agen-plan.md`
  and the `GLOSSARY.md` entry **Setup hook**.
- **Reviewer:** `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking
  `high`, base `61a7100c816d454e73c5fb7fa513dbf731c068b1`.
- **Reviewed body SHA-256:** not recorded for the first draft. The first pass
  reviewed the uncommitted draft before the corrections below.
- **Survey:** `provisionWorkspace` is the only place that creates a worktree.
  `preparePhasePrompt` has one call site in `runOneIssue`. `runCommand` resolves
  on `close`, so a grandchild holds it open. Pi sessions already use
  process-group kills (`src/kernel/pi-supervisor.ts`).
- **Findings:**
  - B1 (blocker): the timeout and the stop request did not bound a hook with
    child processes. **Accepted:** the Timeout section adds
    `CommandRunOptions.processGroup`, and the Proof section adds grandchild
    tests.
  - B2 (blocker): Prettier failed on both documents. **Accepted:** both are
    reformatted.
  - S1: `npm ci` turns on the husky Git hooks in worktrees. **Open assumption,
    answered by the maintainer:** keep plain `npm ci`. See "Git hooks in issue
    worktrees".
  - S2: console runs have no run signal. **Accepted:** stated in the Timeout
    section.
  - S3: corrupt marker behavior. **Accepted:** it counts as absent (step 3).
  - S4: `runIssue` does not exist. **Accepted:** renamed to `runOneIssue`.
  - S5 to S8 concern the plan. See the plan's record.
- **Inspection limits:** Mermaid not rendered. Prettier and markdownlint ran
  from the parent checkout's `node_modules` (same Prettier version, 3.8.3).
- **Confirmation:** a fresh, scoped `reviewer` pass (same model and thinking)
  confirmed B1, B2, and S1 to S8 as resolved, with no new blocker. It also
  checked the process-group kill live on Linux.
- **Final body SHA-256:**
  `06dbf31e31de9db7baebb1cbb9a112ee293509542aea353bbf0cf81211e240e5`
- **Outcome:** `ready`
