# Generic workflow engine

Issue: [#498](https://github.com/rochecompaan/patchmill/issues/498), part of
[#337](https://github.com/rochecompaan/patchmill/issues/337). The Decided design
section of #337 applies.

## Intent

Patchmill has one workflow, and the kernel hard-codes it. This issue adds an
engine that runs a workflow from a YAML file in the repository. The engine
stores the current step and never works it out from the repository.

No production workflow uses the engine yet. Tests prove it with a workflow of
command, ask, and wait steps. #499 then moves the Issue run onto it.

## Goals

- A maintainer can read a workflow file without documentation, and can see who
  or what chooses each exit.
- A run survives a crash, a pause, and a restart, and resumes at its stored
  step.
- An agent cannot change the workflow or the scripts that check its work through
  its worktree.
- The engine works in labels, local, and control-plane mode.

## Non-goals

- Choosing a workflow for an issue, and moving the Issue run to the engine
  (#499).
- The Event ledger of control-plane mode (#491).
- New web page controls or a new board layout.
- Parallel steps, nested workflows, and typed step results.

## Approaches

1. **State file, with Ledger events as history (chosen).** It works in every
   mode today. It keeps the rule that the ledger holds no detailed workflow
   checkpoints and never decides where a run is.
2. **Replay the ledger to find the step.** There is one record, but the issue
   must wait for #491, and both ledger rules change.
3. **A separate background agent for each interactive prompt step.** The
   maintainer would talk to a subagent or through a relay. Rejected: the
   maintainer talks to the parent session only.

## Workflow file

A workflow is `.patchmill/workflows/<name>/workflow.yaml`. Its scripts can stand
beside it.

```yaml
name: bug-fix
description: Fix a bug without a spec or a plan.

steps:
  - id: create-worktree
    run: $PATCHMILL_SCRIPTS/workspace
    sets: [BRANCH, WORKTREE]

  - id: fix
    prompt: Reproduce the bug, fix it, and open a pull request.
    skill: .patchmill/skills/bug-fix
    cwd: $PATCHMILL_WORKTREE
    agent_chooses:
      fixed:
        when: The pull request is open and its tests pass.
        guard: $PATCHMILL_SCRIPTS/pr-check
        goto: wait-for-merge
      unclear:
        when: The issue does not say enough to reproduce the bug.
        end: needs-info

  - id: wait-for-merge
    wait: $PATCHMILL_SCRIPTS/pr-merged
    exit_codes:
      0: { name: merged, goto: review-result }
      1: { name: open, keep_waiting: true }
      3: { name: closed, end: unsuitable }

  - id: review-result
    ask: The fix is merged. Is the bug gone?
    unattended: fixed
    maintainer_chooses:
      fixed: { label: "Yes, clean up", goto: cleanup }
      broken: { label: "No, stop here", end: needs-info }

  - id: cleanup
    run: $PATCHMILL_SCRIPTS/cleanup
    exit_codes:
      0: { name: cleaned, end: done }
      1: { name: kept, end: done }
```

The run starts at the first step.

### Steps

`name`, `description`, and `steps` are required. Each step has an `id` and
exactly one kind:

| Kind     | Value                       | Who or what chooses the exit                | Other keys     |
| -------- | --------------------------- | ------------------------------------------- | -------------- |
| `run`    | Bash                        | The exit code, in `exit_codes`              | `cwd`, `sets`  |
| `prompt` | Text for the agent          | The agent, in `agent_chooses`               | `skill`, `cwd` |
| `ask`    | Question for the maintainer | The maintainer, in `maintainer_chooses`     | `unattended`   |
| `wait`   | Bash that checks something  | The exit code of the check, in `exit_codes` | `cwd`, `sets`  |

`run` is the command kind of #337. `run` and `wait` hold Bash, not names that
Patchmill looks up. The format has no built-in commands.

### Exits

| Key            | Meaning                                                                        | Used by       |
| -------------- | ------------------------------------------------------------------------------ | ------------- |
| `goto`         | The `id` of the next step                                                      | all           |
| `end`          | `done`, `needs-info`, or `unsuitable`                                          | all           |
| `guard`        | Bash that must exit 0 before the engine accepts the exit                       | all           |
| `when`         | Tells the agent when to choose the exit. Patchmill does not check it. Required | `prompt`      |
| `label`        | The option that the maintainer sees. Required and unique                       | `ask`         |
| `name`         | The name of the exit. Required                                                 | `run`, `wait` |
| `keep_waiting` | `true`: the check runs again later                                             | `wait`        |

- An exit has exactly one of `goto`, `end`, and `keep_waiting`. An exit with
  `keep_waiting` has no guard.
- `exit_codes` is optional for `run`, and `agent_chooses` is optional for
  `prompt`. Without it, the step has one exit, `done`. That exit goes to the
  next step in the file, or ends the run as Done after the last step.
- `maintainer_chooses` and the `exit_codes` of a `wait` are required. A `wait`
  needs one or more `keep_waiting` codes, and one or more other exits.
- Step and exit names use lowercase letters, digits, and hyphens.

### Validation

The loader reports every problem at once, with the file and the field, for
example `workflow.yaml: steps.fix.agent_chooses.fixed.goto: no step "wait"`. It
rejects unknown and missing keys, duplicate keys and names, YAML aliases and
custom tags, a bad target, a bad exit code, and a `name` that differs from the
folder. Exit codes are 0 to 255.

Patchmill also ships a JSON Schema for editors and a one-page reference with the
tables in this section. `yaml` becomes a direct dependency.

## Where files come from

At the start of a run, the engine fetches and resolves the base branch to one
commit. It copies the workflow folder and `.patchmill/workflow-scripts/` from
that commit into the run folder, with their file modes. It uses that copy to the
end of the run. A later commit, an uncommitted edit, or an agent's worktree does
not change a run. The digest is the SHA-256 of all copied paths, modes, and
contents. The engine checks it on each resume and stops on a difference.

A `skill` is a path in the main checkout, as phase skills are today. It is not
in the copy, because skills read their siblings.

## What a script gets

`run`, `wait`, and `guard` run as `bash -c <text>` with no input. They start in
the main checkout, or in the step's `cwd`. A `cwd` is a path that can start with
one `$PATCHMILL_<NAME>`. It is not shell code.

| Variable                                | Value                                               |
| --------------------------------------- | --------------------------------------------------- |
| `PATCHMILL_WORKFLOW`                    | The copied folder of this workflow                  |
| `PATCHMILL_SCRIPTS`                     | The copied Shared scripts of the current forge      |
| `PATCHMILL_ISSUE`                       | The issue number. Not set in a run without an issue |
| `PATCHMILL_RUN_ID`, `PATCHMILL_RUN_DIR` | The run and its folder                              |
| `PATCHMILL_HOST`, `PATCHMILL_REPO`      | `github-gh` or `forgejo-tea`, and `owner/repo`      |
| `PATCHMILL_BASE`                        | The base branch                                     |
| `PATCHMILL_<NAME>`                      | Each value that an earlier `sets` stored            |

- `sets: [BRANCH]` stores the value of a `BRANCH=...` line on stdout. The last
  line wins. Other output is only shown. When the step takes an exit from code
  0, each name in `sets` must have a value, or the step fails.
- A name in `sets` uses capitals, digits, and underscores. It cannot be one of
  the fixed names in the table.
- Scripts have the time limit of the Setup hook. A script that reaches it fails.
- The engine refuses to start when the run folder's path has whitespace or shell
  pattern characters, because the documented unquoted form would break.

## Running steps

| Step     | Interactive                                                              | Unattended                                                                    |
| -------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `run`    | Runs at once and shows its output                                        | The same                                                                      |
| `prompt` | Goes into the parent session, the conversation that the maintainer is in | A new Pi session with today's stall watch, Session cap, and Provider failures |
| `ask`    | A choice dialog, in the terminal or on the web page                      | Takes the `unattended` exit. Without one, stops at Needs Info on this step    |
| `wait`   | Checks now, and again when the maintainer says to continue               | Checks now, and once on each pass. The issue stays In Progress                |

- One parent session serves the whole interactive run. It can use subagents, but
  the maintainer talks only to the parent. The engine does not manage context.
- An agent gets the prompt, the skill, the working directory, the run values,
  the exits with their `when` text, and the summary of each earlier step.
- In an interactive run, an agent that stops without an exit waits for the
  maintainer. In an unattended run, Patchmill reminds it once and then stops at
  Needs Info.
- A closed dialog leaves the run at the step. Continuing asks again.

### Failures

A run stops at Needs Info, stays on its step, and shows the error output when:

- a script has an exit code that the step does not list, or reaches its limit;
- a `cwd` has no value or does not exist, or a `sets` name has no value;
- a guard refuses an exit that no agent or maintainer chose;
- an unattended session fails, or reaches the Session cap or Stall limit; or
- one step starts for the 21st time since a maintainer last ended or set a step.
  This stops an endless loop.

Starting the run again retries the step. An exit with `end: needs-info` also
keeps the run on its step, so the run can resume there. `done` and `unsuitable`
are final. A later start of that issue is a new run.

A step that was interrupted starts again. Scripts must therefore be safe to run
twice. An unattended prompt step continues its earlier session when the session
file exists. An interactive one continues in the parent session.

## Ending and moving steps

| Who        | How                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| Agent      | `patchmill_step_done(exit, summary)`. In an interactive run, the skill tells the agent to confirm with the maintainer first |
| Maintainer | The dialog of an `ask` step, or `/patchmill-step <exit>` in the terminal console                                            |
| Maintainer | On the web page, the same dialog, or a message that asks the agent to end the step                                          |
| Maintainer | `patchmill step done <issue> <exit> [--note TEXT]`                                                                          |
| Maintainer | `patchmill step set <issue> <step> [--note TEXT]`                                                                           |

- Every exit goes through the same check. The engine runs the guard. If the
  guard fails, the step does not change, and whoever chose the exit gets the
  guard's error output.
- `step done` accepts any exit of the current step except a `keep_waiting` one.
- `step set` skips guards. It first stops a script or an agent turn that works
  on the current step. It also reopens an ended run.
- Each start of a step has a number, its Step visit. A request names the visit
  that it answers, so a late answer cannot end a newer step.
- Both commands must run in the clone that has the run. If another process holds
  the Issue lock, the command gives that process the request and prints its
  answer. Otherwise the command takes the lock and changes the state itself. It
  does not run the next step.
- An issue without an engine run gives an error. An Issue run on today's code is
  such an issue.

## Run state

The state is `<runsDir>/issue-<N>/workflow/state.json`. The copied files are in
`<run-id>/` beside it. The engine itself takes a run folder and an optional
issue, so that #353 can start a run without an issue.

The state holds a format version, the run ID, the workflow name, commit, and
digest, the current step and visit, the run values, the history, and the events
and issue status that are not sent yet. A history entry holds the step, visit,
exit, next step or end, who ended it (`agent`, `maintainer`, `script`, or
`unattended`), the time, the note, and the guard result (`passed`, `none`, or
`skipped`).

- Only the holder of the Issue lock writes the file. Each write replaces it
  atomically. A step change and its event are one write.
- The engine then appends the event and sets the issue status. If either fails,
  the entry stays in the file, the engine warns, and it tries again on the next
  entry. The idempotency key of an event is its run ID and number, so a resend
  adds no duplicate.
- In control-plane mode, events stay in the file until #491 adds a ledger.
- A damaged file or an unknown format version stops the run and names the file.
  The engine never guesses a step.

There are two Ledger event types: `workflow-run.started`, with the workflow,
commit, and digest, and `workflow-step.changed`, with the history entry. Notes
are cut to 2,000 characters. Events hold no run values or script output. An
older Patchmill cannot read a ledger that has these types.

Entering a run sets In Progress. An end or a stop sets Done, Needs Info, or
Unsuitable through `WorkflowState.setStatus`, which works in each mode.

## Modules

| Module                       | Owns                                                                     |
| ---------------------------- | ------------------------------------------------------------------------ |
| `src/workflow/definition.ts` | Parsing and validation. Turns the short forms into one full set of exits |
| `src/workflow/snapshot.ts`   | The copy from the base commit, and the digest                            |
| `src/workflow/state.ts`      | The state file: atomic writes, format check, and unsent entries          |
| `src/workflow/script.ts`     | Bash, its environment, its limit, and `sets`                             |
| `src/workflow/requests.ts`   | Requests to the process that holds the lock, and their answers           |
| `src/workflow/engine.ts`     | Steps, exits, guards, stops, and resumption                              |
| `src/cli/commands/step/`     | `patchmill step`                                                         |

Callers see a small interface:

```ts
type WorkflowEngine = {
  start(workflow: string): Promise<void>;
  /** Runs steps until the run waits, stops, ends, or pauses. */
  advance(signal?: AbortSignal): Promise<Advance>;
  endStep(request: EndStep): Promise<StepAnswer>;
  setStep(request: SetStep): Promise<StepAnswer>;
};

type Participant = {
  runPrompt(step: PromptVisit, signal: AbortSignal): Promise<PromptEnd>;
  ask(step: AskVisit, signal: AbortSignal): Promise<AskAnswer>;
  /** After a check that must run again: check now, or leave the run waiting. */
  checkAgain(step: WaitVisit, signal: AbortSignal): Promise<"check" | "leave">;
};
```

- `advance` answers requests from `patchmill step` until it returns, also while
  it waits for the maintainer. Unattended, `checkAgain` answers `leave` at once.
- The caller holds the Issue lock during every call. The engine hides the order
  of guard, state write, event, and status.
- `Participant` is the one new seam. It has two production adapters: the parent
  session, and unattended Pi sessions. Tests use a scripted one.
- The parent session adapter uses `sendUserMessage` and `ctx.ui.select`, as
  planning does today. Web sessions run the same extension, so they get the same
  dialogs. `patchmill_step_done` is active only while a prompt step runs.
- In an unattended session, a small extension supplies `patchmill_step_done`. It
  uses the same requests as `patchmill step`.
- `CommandRunner`, `EventLedger`, `WorkflowState`, and the clock are passed in.
- `src/workflow` does not know specs, plans, or pull requests.

## Limits to accept

- An agent has the maintainer's shell account. It can run `patchmill step`, and
  the history then says `maintainer`. Guards and history prevent mistakes, not a
  hostile agent.
- The control plane does not show the current step. A run stays with its clone.
- An unattended prompt step starts without the chat of earlier prompt steps.
  Files, run values, and summaries must carry what it needs.
- For #499: the parent session does the implementation step itself. Today a
  background worker does it.

## Decisions on scope

- **Frontend design does not apply.** The web page and the terminal use dialogs
  that exist today.
- **No ADR.** The state file follows the ledger rules that already exist.
- `GLOSSARY.md` gets six terms: Workflow definition, Step, Step exit, Guard,
  Step visit, and Workflow run state.

## Acceptance criteria

Automated tests check each criterion, except where it says otherwise.

1. The example file loads. An invalid file gives every problem with its file and
   field.
2. A run uses the base commit's files after the base branch, the main checkout,
   and a worktree change them.
3. A workflow of `run`, `ask`, and `wait` steps runs from start to end with real
   Bash scripts. The test includes a pause and a resume in a new engine, a
   refused guard, and `patchmill step set`.
4. Each exit code, `keep_waiting`, and each failure in this spec has its stated
   result.
5. Scripts get the listed variables, and `sets` reaches later steps.
6. An unattended `ask` takes its exit, or stops at Needs Info without one.
7. A prompt step ends through `patchmill_step_done` in both adapters. A refused
   guard returns its error output to the agent. An unattended agent that chooses
   nothing gets one reminder.
8. `patchmill step done` and `step set` work with and without a live process. A
   request for an old visit changes nothing.
9. A crash after the state write, before the event or the status, loses nothing
   and adds no duplicate.
10. State works in all three state tracking modes. In control-plane mode, events
    stay in the file.
11. The existing Issue run tests pass without changes to their expectations.
12. By inspection: the JSON Schema and the reference match the loader.

## Companion artifacts

- [Design page](2026-12-29-issue-498-add-the-generic-workflow-engine-design-page.html)
- [`GLOSSARY.md`](../../GLOSSARY.md)
