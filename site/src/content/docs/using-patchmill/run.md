---
title: Run unattended
description: Triage and run issues one at a time under a process supervisor.
---

`patchmill run` triages and runs issues one at a time until you stop it. It
works in label mode, in local state mode, and in control-plane mode.

```sh
patchmill run
patchmill run --runner local-0
patchmill run --help
```

In label mode and in local state mode, the command accepts no other options. In
control-plane mode, it needs a runner name (see
[Control-plane mode](#control-plane-mode)). The runner loads
`patchmill.config.json` once, at start. Restart the runner after you change the
configuration.

## The loop

Each cycle has two steps:

1. When `run.triageIntervalMinutes` has passed since the last triage, run
   triage, as `patchmill triage` does. Triage runs at the first cycle too.
2. Run one pass of work. A pass is one `patchmill run-once` without `--issue`.
   It cleans up merged issues, resolves a merge conflict, resumes in-progress
   work, and selects the next eligible issue. A
   [Selection hook](/getting-started/configuration/#selection-hook) can set the
   order. Control-plane mode does not use the hook.

The result of the pass decides what happens next:

| Pass result                                        | Next step                        |
| -------------------------------------------------- | -------------------------------- |
| A pull request is ready, or the run stopped        | Start the next cycle at once.    |
| No issue is eligible                               | Wait, then start the next cycle. |
| A planning gate waits for a merge                  | Wait, then start the next cycle. |
| Another attempt or clone holds the issue           | Wait, then start the next cycle. |
| The run threw, or a label or comment update failed | Wait with the error backoff.     |
| The third Needs Info stop in a row, and later ones | Wait with the error backoff.     |

A planning gate wait posts its waiting comment once. Later passes skip the
waiting issue and take other ready work. If the waiting comment or label update
fails, later passes do not retry it. The run output and the run's `result.json`
record the error. To retry, run `patchmill run-once --issue N`. A failed triage
is logged, and the pass still runs.

The Needs Info rule stops a broken provider or Pi installation from moving each
ready issue to `needs-info` without a pause. Issues still move to `needs-info`:
three at once, then one after each error wait.

When a session reaches a usage limit of the model provider, the runner can wait
for the reset and then continue the session. See
[Provider usage limits](/using-patchmill/run-once/#provider-usage-limits). The
runner starts no other issue during this wait. One stop signal ends the wait and
pauses the run.

## See the order on the web board

Run `patchmill serve` in the same checkout, and select **Queue** in the view
switch at the top of the board. The view shows one line for each issue:

- **In progress:** the issues that are already started, with the current step or
  the stop reason.
- **The queue:** the issues that can start, with a place number. The first one
  has the text "Starts next" and its reason. Select another place number to see
  its reason. A started issue that automatic selection continues first has the
  text "Resumes next".
- **Not ready to start:** the issues that wait, for example for another issue,
  for triage or for an answer. They have no number.

When the [Selection hook](/getting-started/configuration/#selection-hook)
returns groups, each group has a heading. A group with the title of an open
milestone also shows the progress of the milestone. The count of closed issues
comes from the host, and GitHub also counts closed pull requests. A milestone
title with double spaces or more than 200 characters shows no progress, because
Patchmill cleans the group names of the hook.

A note above the queue says when no hook is set or the hook failed. The view
then shows the oldest issue first. After a failed hook, issues in progress come
before the others, as in a run. With only the deprecated `skills.selection`, the
board does not start an agent session, so it cannot say which issue is next when
two or more issues can start. In control-plane mode, the order is that of the
control plane.

The runner can start another issue than the board shows in these cases:

- The board reads the host at most once each minute. Its data can be behind.
- An unattended run resolves a merge conflict of a finished issue before it
  starts the first issue of the queue. The board does not show this work.
- An issue waits on the board while its planning pull request is open. In rare
  cases the runner starts it: the pull request has a closing reference, a later
  implementation branch exists, or the runner cannot read the run facts.
- An issue with the Unsuitable label is not on the board. If it also has the
  Ready label, the runner can start it.

## Merge conflicts

When one pull request merges, another open Patchmill pull request can conflict
with the base branch. Before it selects new work, a pass checks each Done issue
with an open implementation pull request. It runs `git merge-tree` on the
fetched branches, so the check is the same for every host. Planning pull
requests are not checked.

The oldest conflicting issue goes first. Its status changes to In Progress, and
an agent merges the base branch into the issue branch. It never rebases or
force-pushes. Patchmill then checks the pushed branch: it must merge cleanly,
and it must contain its previous head and the base commit. The issue then goes
back to Done. If the agent cannot resolve the conflict, or a check fails, the
issue stops with Needs Info and a comment that names the files.

A pull request is not tried again while its head and the base stay the same. A
new attempt also waits at least `run.conflictRetryMinutes` after the last one.
When another run holds the issue, the pass skips it and selects other work.

## Backoff

The `run.idleBackoff` and `run.errorBackoff` settings each have an
`initialSeconds` and a `maxSeconds` value. The wait doubles after each pass of
the same kind, up to `maxSeconds`. Jitter makes the actual wait between half and
all of that value. A pass that does work resets both waits. An idle pass resets
the error wait, and an error resets the idle wait.

| Key                               | Default |
| --------------------------------- | ------- |
| `run.triageIntervalMinutes`       | `5`     |
| `run.conflictRetryMinutes`        | `30`    |
| `run.idleBackoff.initialSeconds`  | `60`    |
| `run.idleBackoff.maxSeconds`      | `900`   |
| `run.errorBackoff.initialSeconds` | `30`    |
| `run.errorBackoff.maxSeconds`     | `1800`  |
| `run.waitBackoff.initialSeconds`  | `60`    |
| `run.waitBackoff.maxSeconds`      | `900`   |

Only control-plane mode uses `run.waitBackoff`. It sets the next check time of
one assignment that waits, for example for a review. Each assignment has its own
wait.

Triage runs only between waits. So during a long wait, triage can run less often
than `run.triageIntervalMinutes`.

## One runner per clone

The runner takes a lock at `<git common directory>/patchmill/run.lock`. All
worktrees of the clone share this file. A second `patchmill run` in the same
clone exits with code 2 and names the owner.

The operating system frees the lock when the runner exits, also after a crash.
The file keeps a record with the instance ID, PID, process start marker, host,
and repository. On the next start, Patchmill replaces a record only when it is
demonstrably stale on the same host: its PID is gone, or the PID now belongs to
another process. A record from another host is never replaced. Remove the file
by hand when that runner is gone.

The lock does not cover a second clone of the repository:

- In local state mode, run one runner per repository. Two clones do not share
  local state.
- In label mode, two clones can still race for the same claim in a short window,
  as with `run-once`.
- In control-plane mode, run one runner in each clone. The control plane gives
  each issue to one runner at a time.

## Control-plane mode

With `workflow.stateTracking` set to `"control-plane"`, `patchmill serve` runs
the control plane. The control plane gives each runner its work as assignments.
Each runner can run in a different clone or on a different machine.

Give each runner a name with `--runner <name>`, or with the `PATCHMILL_RUNNER`
environment variable. When you set both, `--runner` wins. A name has 1 to 200
letters, digits, dots, underscores, or hyphens. In label mode and in local state
mode, `--runner` and `PATCHMILL_RUNNER` are errors.

Give each clone its own name, and keep that name after a restart. A runner finds
its assignments by its name. Two clones with the same name share assignments,
and their issue locks do not stop each other. Do not copy one `PATCHMILL_RUNNER`
value to a second clone.

```sh
PATCHMILL_RUNNER=local-0 patchmill run
```

Each pass of a control-plane runner does these steps:

1. It reads its active assignments from the control plane.
2. It checks each assignment for completion. When the pull request is merged,
   the runner cleans up the issue and completes the assignment.
3. It starts its oldest assignment that is ready or in progress.
4. Only when it has no such assignment, it asks the control plane for the next
   issue.

A runner has at most `--max-assignments-per-runner` active assignments. The
default is 3. Assignments that wait for a review or for an answer count toward
this limit. When an issue cannot start and no work on it exists, the runner
gives the assignment back, and the issue is ready again.

A control-plane runner does not triage yet. Run `patchmill triage` to triage
issues. It also does not resolve merge conflicts yet. When the pull request of
an assignment conflicts with the base branch, resolve the conflict yourself, or
abandon the assignment.

### Manage assignments

```sh
patchmill control-plane list
patchmill control-plane abandon --assignment <id> --reason <text>
patchmill control-plane pause --assignment <id>
patchmill control-plane resume --assignment <id>
```

- `list` shows the active assignments, one line each.
- `abandon` ends an assignment and makes its issue ready again.
- `pause` stops an assignment from starting. `resume` lets it start again.

A runner that runs an issue does not stop when you abandon or pause its
assignment. Stop that runner before you abandon the assignment. If you do not,
its next status write fails, and the runner stops for operator action.

## Event ledger

In label mode and in local state mode, the runner opens the Event ledger of the
clone after the lock, at `<git common directory>/patchmill/ledger.sqlite`. All
worktrees of the clone share this file. Separate clones do not. The runner
records Pi usage in it. Later releases also record runner, Run attempt, and
budget events.

- When the file does not exist, the runner creates it and prints
  `patchmill run: created a new Event ledger <path> (ledger <id>)`.
- When the file is corrupt, or is not a ledger, the runner exits with code 1
  before it selects work. It never replaces an existing ledger. To start a new
  ledger, move the file aside.
- When a newer Patchmill wrote the file, the runner exits with code 1. Use a
  newer Patchmill.

### Pi usage

The runner records one `usage.recorded` event for each Pi model call of a Run
attempt, triage, Issue ranking, or Retro session. The event has the tokens, the
estimated cost, the issue, the Run attempt, and the phase. The runner records
the usage of a run directory when its session ends. It also records unrecorded
usage when it starts and before each Issue selection. Recording a directory
again adds no events.

When usage evidence is missing, malformed, or in conflict with a recorded event,
the runner records a Usage-data fault and prints
`patchmill run: usage-data fault in <source>: <reason> <file>:<line>`. A fault
never becomes usage with zero cost. When you repair the file, the next recording
clears the fault.

Each recorded directory gets a `usage-recorded.json` marker. Keep a run
directory unless its marker has the status `recorded` for the current ledger,
lists no skipped entries, and has the same files as the directory now. Its
producer must also have stopped, or the marker must be at least 7 days old.

## Stop and exit codes

The first `SIGINT` or `SIGTERM` stops the loop. The active run or triage gets
the stop request. A run pauses: Patchmill publishes no comment or label change,
the issue stays `in-progress`, and the next start resumes it. Verified completed
work still publishes. A second signal forces an exit.

| Exit code | Meaning                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 0         | A clean stop after a signal.                                                                                                   |
| 1         | Invalid arguments, configuration, or mode, a failed host CLI check, an unusable Event ledger, a fatal error, or a forced exit. |
| 2         | Another runner owns the lock, or its record is not demonstrably stale.                                                         |

## Run it under systemd

```ini
[Unit]
Description=Patchmill runner for my-repo

[Service]
WorkingDirectory=/srv/my-repo
ExecStart=/usr/bin/env patchmill run
Restart=on-failure
RestartPreventExitStatus=2
KillSignal=SIGTERM
KillMode=control-group
TimeoutStopSec=30

[Install]
WantedBy=default.target
```

`KillMode=control-group` is the systemd default. Keep it. A forced exit ends the
runner before Pi stops, and a Pi process group that ignores `SIGTERM` can then
stay alive. The control group kill stops it. `TimeoutStopSec=30` gives the
active Pi session time to stop after the first signal.

## Logs

The runner writes one line per event to stderr, with the prefix
`patchmill run:`. Events include start, triage start and end, the pass result,
each wait, errors, and the stop. The output of each run and triage is the same
as for `run-once` and `triage`.
