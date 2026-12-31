---
title: Workflow files
description:
  The format of a Patchmill workflow, what its scripts get, and the commands
  that end or move a step.
---

A workflow file lists the steps of one workflow. The Patchmill workflow engine
runs these steps and stores the current one. A run can then resume there after a
pause or a crash.

No command starts a workflow file yet. Issue runs still use the workflow that
Patchmill has built in.

## Example

A workflow is `.patchmill/workflows/<name>/workflow.yaml` on the base branch.
Its scripts can stand beside it.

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

For checks in an editor, use the JSON Schema `docs/workflow.schema.json` of the
Patchmill package.

## Steps

`name`, `description`, and `steps` are required. `name` is the name of the
folder. Each step has an `id` and exactly one kind:

| Kind     | Value                       | Who or what chooses the exit                | Other keys     |
| -------- | --------------------------- | ------------------------------------------- | -------------- |
| `run`    | Bash                        | The exit code, in `exit_codes`              | `cwd`, `sets`  |
| `prompt` | Text for the agent          | The agent, in `agent_chooses`               | `skill`, `cwd` |
| `ask`    | Question for the maintainer | The maintainer, in `maintainer_chooses`     | `unattended`   |
| `wait`   | Bash that checks something  | The exit code of the check, in `exit_codes` | `cwd`, `sets`  |

`skill` is the path of a skill folder in the main checkout. `unattended` names
the exit that a run without a maintainer takes. Without it, such a run stops at
Needs Info.

## Exits

| Key            | Meaning                                                                        | Used by       |
| -------------- | ------------------------------------------------------------------------------ | ------------- |
| `goto`         | The `id` of the next step                                                      | all           |
| `end`          | `done`, `needs-info`, or `unsuitable`                                          | all           |
| `guard`        | Bash that must exit 0 before Patchmill accepts the exit                        | all           |
| `when`         | Tells the agent when to choose the exit. Patchmill does not check it. Required | `prompt`      |
| `label`        | The option that the maintainer sees. Required and unique                       | `ask`         |
| `name`         | The name of the exit. Required                                                 | `run`, `wait` |
| `keep_waiting` | `true`: the check runs again later                                             | `wait`        |

- An exit has exactly one of `goto`, `end`, and `keep_waiting`. An exit with
  `keep_waiting` has no guard.
- `exit_codes` is optional for `run`, and `agent_chooses` is optional for
  `prompt`. Without it, the step has one exit, `done`. That exit goes to the
  next step in the file, or ends the run as Done after the last step.
- A `wait` needs one or more `keep_waiting` codes, and one or more other exits.
- Step and exit names use lowercase letters, digits, and hyphens. Exit codes are
  0 to 255.
- YAML aliases, custom tags, and duplicate keys are errors.
- `end: needs-info` keeps the run on its step. When you start the run again, it
  tries that step again. `done` and `unsuitable` are final.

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
  line wins. A name uses capitals, digits, and underscores. It cannot be one of
  the fixed names in the table.
- Patchmill stores the values when it accepts the exit. The guard of that exit
  already gets them.
- When the step takes an exit from code 0, each name in `sets` must have a
  value, or the run stops. For another code, a missing value is not an error.
- A script has the time limit of the
  [Setup hook](/reference/environment-and-config/).
- A script can run twice, for example after a crash. Write it so that a second
  run is safe.

## Trust

At the start of a run, Patchmill copies the workflow folder and
`.patchmill/workflow-scripts/` from one commit of the base branch. The run uses
that copy to its end. An edit in a worktree does not change it.

**Only `$PATCHMILL_WORKFLOW` and `$PATCHMILL_SCRIPTS` point into the copy.** A
script text can also run project code, such as `npm test` or `./check` in the
worktree, and an agent can change that code. Keep the checks that you must trust
in the workflow folder. A `skill` is not in the copy.

## End or move a step

Run these commands in the clone that has the run:

```bash
patchmill step done <issue> <exit> [--note TEXT]
patchmill step set <issue> <step> [--note TEXT]
```

- `step done` ends the current step through an exit. The guard of the exit must
  pass. It accepts each exit except a `keep_waiting` one.
- `step set` moves the run to any step. It skips guards, and it can reopen an
  ended run.
- Neither command runs the next step.
- When you end the run with a note, Patchmill can post the note on the issue. Do
  not write private values in it. Patchmill never posts the summary of an agent.
  That summary stays in the run state on the runner.
- In an interactive run, you can also type `/patchmill-step <exit> [note]` in
  the terminal or on the web page.

A run also stops at Needs Info when exits lead to one step for the 21st time.
Start the run again to continue.
