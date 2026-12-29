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
that commit into the run folder, byte for byte and with their file modes. It
uses that copy to the end of the run. A later commit, an uncommitted edit, or an
agent's worktree does not change a run. The digest is the SHA-256 of all copied
paths, modes, and contents. The engine checks it before each script and on each
resume, and stops on a difference.

- The engine works on the main checkout, also when a command starts in a linked
  worktree.
- **Only the two variables name trusted files.** `$PATCHMILL_WORKFLOW` and
  `$PATCHMILL_SCRIPTS` point into the copy. A script text can also run project
  code, such as `npm test` or `./check` in the worktree. An agent can change
  that code. The reference page says so, and tells authors to keep the checks
  that they must trust in the workflow folder.
- A `skill` is a path to a skill folder in the main checkout, as phase skills
  are today. It is not in the copy, because skills read their siblings. A path
  that is missing, or that leaves the checkout, is a validation error. Without a
  `skill`, the agent gets only the prompt.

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
  line wins. Other output is only shown. The file must name each value that a
  step sets, so that a reader can see where a value comes from.
- The engine stores the values together with the exit that it accepts. The guard
  of that exit already gets them. A `keep_waiting` check, a refused exit, a
  failed script, and an exit chosen by hand store nothing.
- When the step takes an exit from code 0, each name in `sets` must have a
  value, or the step fails. An exit from another code stores the values that the
  script printed, and a missing one is not an error.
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
- a `cwd` has no value or does not exist;
- a step takes an exit from code 0 and a `sets` name has no value;
- a guard refuses an exit that no agent or maintainer chose;
- an unattended session fails, or reaches the Session cap or Stall limit; or
- exits lead to one step for the 21st time since its loop count was 0. This
  stops an endless loop.

Starting the run again retries the step. An exit with `end: needs-info` also
keeps the run on its step, so the run can resume there. `done` and `unsuitable`
are final. A later start of that issue is a new run.

### Workflow step visits

Each visit has a number. A request names the visit that it answers, so a late
answer cannot end a newer step.

| Event                                                          | Visit | Loop count                  |
| -------------------------------------------------------------- | ----- | --------------------------- |
| An exit leads to a step, also to the same step                 | New   | One more for that step      |
| `step set`                                                     | New   | All counts start again at 0 |
| A maintainer ends a step                                       | New   | All counts start again at 0 |
| A stopped run starts again                                     | New   | All counts start again at 0 |
| A `wait` checks again, in the same pass or a later one         | Same  | No change                   |
| A question appears again after a closed dialog or refused exit | Same  | No change                   |
| A run resumes after a pause or a crash                         | Same  | No change                   |

A `run` or `wait` that was interrupted runs again, so scripts must be safe to
run twice. An unattended prompt step has one session folder for each visit. A
resumed visit continues the session in it, and a new visit starts a new session.
An interactive one continues in the parent session.

## Ending and moving steps

| Who        | How                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| Agent      | `patchmill_step_done(exit, summary)`. In an interactive run, the skill tells the agent to confirm with the maintainer first |
| Maintainer | The dialog of an `ask` step, in the terminal or on the web page                                                             |
| Maintainer | `/patchmill-step <exit> [note]` for any step, typed in the terminal or as a message on the web page                         |
| Maintainer | `patchmill step done <issue> <exit> [--note TEXT]`                                                                          |
| Maintainer | `patchmill step set <issue> <step> [--note TEXT]`                                                                           |

Today a Web session puts the author's name before each message, so Pi does not
see a command. It will send `/patchmill-step` messages without the name. A Web
session also keeps showing a question after Pi has dropped it. The parent
session will tell it to close the question when someone ends or moves an `ask`
step in another way.

- Every exit goes through the same check. The engine runs the guard. If the
  guard fails, the step does not change, and whoever chose the exit gets the
  guard's error output.
- `step done` accepts any exit of the current step except a `keep_waiting` one.
- `step set` skips guards. It also reopens an ended run.
- When someone other than the agent ends or moves a step, the engine first stops
  the script or agent turn that works on it. It starts the next step only after
  that turn has settled. So an old turn cannot end the next step.
- `step done` and `step set` must run in the clone that has the run. They do not
  run the next step.

### Requests to a live run

`patchmill step` first tries to take the Issue lock. With the lock, it changes
the state itself. Without it, it writes a request file with a new ID, the run,
and the visit, and it waits.

- The process with the lock takes the request by a rename, applies it, and
  writes the answer. The history entry holds the request ID.
- While it waits, the command also tries the lock. If the other process died,
  the command gets the lock and reads the history. An entry with its request ID
  means that the change happened. Otherwise the command applies the change
  itself, with the usual visit check.
- If no process takes the request in 30 seconds, the command withdraws it by a
  rename and says that the live process does not serve step commands. Only one
  of the two renames can win.
- After a request is taken, the command waits for its answer, because a guard
  can be slow. A request left by a dead command gets the same visit check.
- A process that starts to serve requests first settles the ones that a dead
  process had taken. No step starts or resumes before that is done. It looks for
  the request ID in the history of the named run, also when that run has ended
  and moved. If it finds the ID, it answers that the change happened. If not, it
  applies the request with the usual run and visit check.

An issue without an engine run gives an error. An Issue run on today's code is
such an issue.

## Run state

The current run is `<runsDir>/issue-<N>/workflow/state.json`. The copied files
are in `<run-id>/` beside it. When a new run starts, the state file of the ended
run moves into its own `<run-id>/` folder. The engine itself takes a run folder
and an optional issue, so that #353 can start a run without an issue.

The state holds a format version, the run ID, the workflow name, commit, and
digest, the current step and visit, the loop counts, the run values, the
history, the events that are not sent yet, and whether the issue status is sent.
A history entry holds the step, visit, exit, next step or end, who ended it
(`agent`, `maintainer`, `script`, or `unattended`), the time, the note, the
guard result (`passed`, `none`, or `skipped`), and the request ID, if any.

- Only the holder of the Issue lock writes the file. Each write replaces it
  atomically. A step change and its event are one write.
- **Events are complete.** After the write, the engine appends the event. If
  that fails, the event stays in the file and the engine warns. On each entry,
  the engine sends the unsent events of every run of the issue, oldest run
  first. The idempotency key is the run ID and event number, so a resend adds no
  duplicate.
- In control-plane mode, events stay in the file until #491 adds a ledger.
- **The issue status shows only the latest state.** The engine computes it from
  the run state, and does not queue old ones. Before it writes, it reads the
  issue and skips a status that is already set. So a crash between the write and
  its record adds no second status.
- `advance` retries an unsent status before it does anything else, also for an
  ended run. Its caller already owns the issue, and in control-plane mode gives
  a `WorkflowState` with its runner name, so the control plane refuses a runner
  that lost the Assignment. `patchmill step` writes only the status of its own
  change, as `patchmill status set` does. When it finds its change already made
  by a dead process, it leaves an unsent status to the next `advance`.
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
  /** The current step, its visit, and its exits. */
  current(): Promise<CurrentStep | undefined>;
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
  dialogs. `patchmill_step_done` is active only while a prompt step runs. The
  adapter stops a turn with the `abort()` of Pi's extension context, and uses
  Pi's `agent_settled` event to know that the turn is over.
- The signal of a participant aborts when someone other than its agent ends or
  moves the step. An agent that ends its own step finishes its turn.
- In an unattended session, a small extension supplies `patchmill_step_done`. It
  uses the same requests as `patchmill step`. The session has the background
  work and command timeout extensions of today's phase sessions. Its reminders,
  stall recovery, and Session cap warning tell the agent to end the step, not to
  return today's JSON result.
- `CommandRunner`, `EventLedger`, `WorkflowState`, and the clock are passed in.
- `src/workflow` does not know specs, plans, or pull requests.

## Limits to accept

- An agent has the maintainer's shell account. It can run `patchmill step`, and
  the history then says `maintainer`. Guards and history prevent mistakes, not a
  hostile agent.
- The copied files are in a folder that an agent can write. The digest finds an
  accidental change, not a hostile one that also edits the state file.
- An older Patchmill cannot read an Event ledger that has the new event types.
- The control plane does not show the current step. A run stays with its clone.
- An unattended prompt step starts without the chat of earlier prompt steps.
  Files, run values, and summaries must carry what it needs.
- For #499: the parent session does the implementation step itself. Today a
  background worker does it.

## Decisions on scope

- **Frontend design does not apply.** The web page and the terminal use dialogs
  and the message box that exist today.
- **No ADR.** The state file follows the ledger rules that already exist.
- `GLOSSARY.md` gets six terms: Workflow definition, Workflow step, Workflow
  step exit, Workflow guard, Workflow step visit, and Workflow run state. This
  spec uses the short forms "step", "exit", "guard", and "visit".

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
8. `patchmill step done` and `step set` work with a free lock, with a live
   process, and when that process dies before or after the change. The change
   happens once. A request for an old visit changes nothing.
9. `/patchmill-step` ends a `prompt` and a `wait` step from the terminal and
   from a Web session, and shows a refused guard's error output.
10. A `wait` that checks more than 20 times keeps its visit and does not stop.
11. A crash after the state write loses no event and adds no duplicate event.
    Events of an ended run are sent after a new run starts. The issue gets the
    status of the latest state once. A status that a later state replaced can be
    skipped.
12. State works in all three state tracking modes. In control-plane mode, events
    stay in the file.
13. The existing Issue run tests pass without changes to their expectations.
14. By inspection: the JSON Schema and the reference match the loader.

## Companion artifacts

- [Design page](2026-12-29-issue-498-add-the-generic-workflow-engine-design-page.html)
- [`GLOSSARY.md`](../../GLOSSARY.md)

## Planning review

Scope of both passes: the spec and the plan together. Reviewer: canonical
`reviewer`, `openai-codex/gpt-6.3-astra`, medium thinking, configured model.
Base: `630e8a833bd16fee3ae5d4e171050814a64ea3fe`.

### Initial pass

- Spec body: `9bbdc585d6963b754ef680f5bc0897f8eee1ade1daf6f7b86d2e5f1307cbaeec`
- Plan body: `3766e3e3b66830385814a1ab8311a386ec81386d8ac214a1e8953f18656b7084`
- Survey: the engine is a deep module, and `Participant` is a real seam. The
  weak parts were recovery, requests, and session wiring.

| Finding                                     | Disposition                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B01 Status delivery after a crash           | Accepted: the status shows the latest state, and an equal status is skipped                                                                                 |
| B02 Lost events of ended runs               | Accepted: each entry sends the events of every run                                                                                                          |
| B03 Visits and loop count                   | Accepted: the Workflow step visits table                                                                                                                    |
| B04 Requests to a live run                  | Accepted: request IDs, a claim by rename, and recovery                                                                                                      |
| B05 Ending any step by hand                 | Accepted: `/patchmill-step`, also as a web message                                                                                                          |
| B06 Old turns of the parent session         | Accepted: abort, settle, and one bound visit                                                                                                                |
| B07 Unattended wiring                       | Accepted: plan Tasks 4 and 6                                                                                                                                |
| B08 Trust in scripts                        | Accepted: exact copy, digest check, and a stated trust rule                                                                                                 |
| B09 Rules for `sets`                        | Accepted, but the `sets` list stays. The maintainer saw it in the format that they approved                                                                 |
| B10 Design page                             | Accepted: page rebuilt                                                                                                                                      |
| S01 Exact commands, S03 Generic stall texts | Accepted                                                                                                                                                    |
| S02 Paths with spaces                       | Rejected: the maintainer approved the unquoted form, and quotes inside YAML make the file harder to read. The engine refuses such a path with a clear error |

### Confirmation

- Spec body: `89e7d18c4cec4acd29a0dbcebf9b67f74c3f4543aa435d2ab42fcf488a4b698a`
- Plan body: `2cba86d248e20be7c50fbbb7d1f446c14f70017ee7389533295093e1ed105bdb`
- Design page object: `1f52795a44b70d345c1919621187c42e5a9b53ad`
- Resolved: B02, B03, B05, B06, B07, B08, S01, S02, and S03.
- Still blocked: B01, B04, B09, and B10. New: B11, `openSnapshot` had no main
  checkout for skills. S04 asked for test counts, and S05 for a repeatable
  manual check.
- All are accepted and corrected after this pass. No reviewer has confirmed
  these last corrections.
- Limits: static review. No build, test, or Pi session ran.
- Spec body after the last corrections:
  `c87090ae17b99187653a83146547c7c5f1d074642517c6770020e97a7fe690ad`
- Plan body after the last corrections:
  `23be95efe0a679ecf4954e785d6476488d0eb928043a06214b88860b4e779506`
- Outcome: `blocked`. The maintainer decides about one more review.

### Second review

The maintainer said that the last corrections look good, and asked for a new
review. Same scope, reviewer, model, and base as above.

- Spec body: `c87090ae17b99187653a83146547c7c5f1d074642517c6770020e97a7fe690ad`
- Plan body: `23be95efe0a679ecf4954e785d6476488d0eb928043a06214b88860b4e779506`
- Design page object: `e47e3e650de2cb495bcd892ea7d65f243d3daf3e`
- Survey: B01, B04, B09, B10, B11, S04, and S05 are resolved. The module
  structure stays as it is.

| Finding                                                     | Disposition                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------- |
| B12 A resumed step can run before an old request is settled | Accepted: `advance` awaits the recovery of requests before any step |
| B13 A web question stays open after its step ended          | Accepted: a status record closes the question                       |
| B14 The page did not say that `step set` can reopen a run   | Accepted: added to the page                                         |
| S06 Unsent status of an ended run                           | Accepted: `advance` sends it first, with a crash test               |
| S07 Trusted authors in prompts                              | Accepted: passed to the engine                                      |
| S08 Skills are not in the copy                              | Accepted: added to the page                                         |

### Confirmation of the second review

- B12, B13, B14, S06, S07, and S08 are resolved. There are no new blockers.
- S09, one more path in the file list of the page: rejected. Plan Task 6 names
  `src/kernel/pi-rpc-protocol.ts` and its use, and the page already describes
  the change of the Web session.
- Limits: static review. No build, test, or Pi session ran.
- Final spec body:
  `a11762e909a514d7b7bec58f3a7b15ddfcfbd2133f9b47df158dc43673544bb0`
- Final plan body:
  `3806c508eed000369262fa051c404de45d5b7f4e8933cbf807315de00cc3400b`
- Final design page object: `c5dd49970b5e8a59a01c0fbafb061270e1ff5685`
- Outcome: `ready`.

### Glossary names after the second review

The maintainer asked for workflow-specific glossary terms: Workflow step,
Workflow step exit, Workflow guard, and Workflow step visit. The edit renames
terms, headings, and references, and says that the spec uses short forms. It
changes no behavior. The maintainer ruled that these renames need no new review.

- Final spec body:
  `45fdca622daf17cc2ea12c4ba87c8421e0240edcea2182dfe5867974f6fcc4dc`
- Final plan body:
  `1212613034dee632b33675e11c384011bf0a0e3d150a9a4fb5611eb560e0ab80`
- Final design page object: `406f323b9a84abff9e50934699781dcebb5af09e`
- Outcome: `ready`, by that ruling.
