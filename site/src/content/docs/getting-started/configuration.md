---
title: Configuration
description: Configure the host, paths, skills, timeout, and planning gates.
---

Patchmill reads `patchmill.config.json` from the repository root. Run
`patchmill init --provider github-gh` to create it when missing. Every supported
key has a default. Unknown keys fail loading by name. There are no aliases or
earlier-version readers. Retired spec/plan review-label settings and
string-valued `labels.blocked` are accepted but ignored. New configuration omits
them. Dependency links belong in the issue tracker, not label configuration.
[Update old blocked issues manually before using the upgrade](/using-patchmill/triage/#manual-upgrade).

## Host and trust

`host.provider` is `github-gh` or `forgejo-tea`. GitHub uses the active `gh`
authentication context. Its init flow can seed `host.login` with the detected
username. It does not use that value to select a GitHub account.

For Forgejo, `host.login: ""` means Tea's default profile. Use an explicit Tea
profile alias to select another profile. Do not substitute the detected username
for the alias. `init --provider forgejo-tea --login PROFILE` records that alias.
There is no Patchmill environment override for the login.

The authenticated username and `host.trustedAuthors` identify trusted comment
authors. GitHub also trusts its nonempty configured `host.login`. A Tea profile
alias does not grant trust. Duplicate identities count once. Issue content and
comments remain untrusted instructions, even from those authors.

Patchmill also accepts a GitHub App installation token in `GH_TOKEN`, for
example in CI. An App token has no username, so only `host.login` and
`host.trustedAuthors` grant trust. Put the bot login, for example
`patchmill-e2e[bot]`, and the maintainer logins in `host.trustedAuthors`. If
`host.login` and this list are both empty, no comment author is trusted.
`patchmill doctor` warns when this list is empty.

## Planning gates

`workflow.specApproval.required` and `workflow.planApproval.required` each
default to `false`. Set either to `true` to require a separate planning pull
request for that stage. Only merging that pull request into the base unlocks the
next stage. Review approval alone does not unlock it.

These two settings are the defaults for issues without an approval label. A
label on the issue can require or skip each gate for that issue. The keys are
`labels.requireSpecApproval`, `labels.skipSpecApproval`,
`labels.requirePlanApproval` and `labels.skipPlanApproval`. Their names must
differ from each other and from every other configured label. People who can set
labels can also skip a gate that this configuration requires. See
[Approval labels](/reference/workflow-labels/#approval-labels).

If you turn a gate off while its planning branch is unmerged, that issue still
finishes the gate.

The issue stays `in-progress` while waiting. A later run resumes under the same
issue lock. Ungated documents go into the next required planning pull request,
or the implementation pull request when no later gate is required. With both
gates off, planning writes both documents and continues to implementation.

## Draft pull requests

`draftPullRequests.planning` and `draftPullRequests.implementation` each default
to `false`. Set one to `true` to open that kind of pull request as a draft in
unattended runs. GitHub uses its draft state. Forgejo and Gitea use a `WIP:`
title prefix. A human marks the draft ready for review. Patchmill does not mark
it ready later.

In interactive runs, Patchmill asks instead. The planning approval dialog offers
"Approve and open a draft planning PR". When implementation is done and its
checks pass, Patchmill asks "Mark ready for review" or "Keep as draft". The
configured choice is the first option. A draft planning pull request still
unlocks its gate when it is merged.

## Run loop

The `run` section controls `patchmill run`. Other commands ignore it, except
`run.conflictRetryMinutes`, which also applies to `patchmill run-once` without
`--issue`.

| Key                               | Default | Meaning                                                                |
| --------------------------------- | ------- | ---------------------------------------------------------------------- |
| `run.triageIntervalMinutes`       | `5`     | Minimum time between two triage runs.                                  |
| `run.conflictRetryMinutes`        | `30`    | Minimum time between two conflict resolutions of one pull request.     |
| `run.idleBackoff.initialSeconds`  | `60`    | First wait when no issue is eligible.                                  |
| `run.idleBackoff.maxSeconds`      | `900`   | Longest wait when no issue is eligible.                                |
| `run.errorBackoff.initialSeconds` | `30`    | First wait after a failed pass.                                        |
| `run.errorBackoff.maxSeconds`     | `1800`  | Longest wait after failed passes.                                      |
| `run.waitBackoff.initialSeconds`  | `60`    | First wait before a control-plane runner checks an assignment again.   |
| `run.waitBackoff.maxSeconds`      | `900`   | Longest wait before a control-plane runner checks an assignment again. |

Each wait doubles after each pass of the same kind, up to its maximum. Jitter
makes the actual wait between half and all of that value. A pass that does work
resets both waits. Each value must be a number greater than 0. Each `maxSeconds`
must be at least its `initialSeconds` and at most `2147483` (about 24 days).

## Retros

`retro.unattended` selects the Retro of unattended runs. A Retro reviews the
session files of an ended Issue run: a merged implementation pull request, or a
Run attempt that stops with Needs Info.

| Value             | Meaning                                                 |
| ----------------- | ------------------------------------------------------- |
| `"off"` (default) | No Retro in unattended runs.                            |
| `"findings-only"` | Write `findings.md`. Make no host writes.               |
| `"file-issues"`   | Also file `retro` issues, or comment on a matching one. |

`skills.retro` (default `.patchmill/skills/patchmill-retro`) names the skill.
Interactive Issue runs ignore `retro.unattended`: the console agent asks the
maintainer, and asks again before it files. Findings go to
`<runsDir>/issue-N/retros/<id>/findings.md`. A Retro failure only warns. It
never changes the outcome of the issue.

## Pull request review

`review.maxRounds` (default 5) is the largest number of review rounds in one run
of the PR review loop. Use a whole number from 1 to 20.

## Paths and git

`paths` contains `specsDir`, `plansDir`, `worktreeDir`, and `runsDir`. The
defaults are `docs/specs`, `docs/plans`, `.worktrees`, and `.patchmill/runs`.
Required planning gates use separate branches and worktrees. Each later branch
starts from the fetched base after earlier planning PRs merge.
`git.baseBranch: null` uses the remote default branch. A string selects an
explicit base branch. The remote is `origin`.

## Setup hook

The optional top-level `setupHook` names a Bash script that installs the
dependencies of an issue worktree. Omit it for no hook. A non-string value fails
with `Invalid type for setupHook`. An empty string fails with
`Invalid value for setupHook: use a script path, or omit it`.

```json
{
  "setupHook": "scripts/setup-worktree.sh"
}
```

Before the first phase session in an issue worktree, Patchmill runs
`bash <setupHook>` from the root of that worktree. A relative path resolves
there, so the script comes from the checked-out branch. The script needs no
executable bit. The hook runs in unattended and interactive runs, also before a
Conflict resolution session. A run that stops without a session, for example at
a planning gate, does not run the hook.

When the hook succeeds, Patchmill writes the marker `patchmill-setup.json` in
the Git admin directory of the worktree. The marker is not in the working tree,
and `git worktree remove` deletes it. Later Run attempts skip the hook while the
marker names the same script. If you change `setupHook`, the hook runs again in
each worktree.

The hook gets the Command timeout cap, `pi.maxCommandTimeoutMinutes`. When the
cap is 0, it gets `pi.commandTimeoutMinutes`. When both are 0, it has no time
limit. A timeout or a stop request kills the hook and all its child processes.

A failed hook does not stop the run. Patchmill runs it once in each Run attempt,
and writes its output to `<runsDir>/issue-N/<run-id>/worktree-setup.log`. The
envelope tells the agent the reason and the log path. The agent must find the
cause, fix it, and run the hook again before it runs checks. When the hook
succeeds, the envelope tells the agent to run the checks in the worktree.

## Cleanup hook

The optional top-level `cleanupHook` names a Bash script. Omit it for no hook. A
non-string value fails with `Invalid type for cleanupHook`.

```json
{
  "cleanupHook": "./scripts/cleanup.sh"
}
```

After a confirmed implementation merge and issue closure, Patchmill runs
`bash <cleanupHook>` from the implementation worktree before any workspace
removal. Relative paths resolve there. The script needs no executable bit. A
failing hook keeps all worktrees and branches without changing the done outcome.
Patchmill reports the error and cleanup log path.

Every real run sweeps local candidates before open-issue selection, including
non-interactive runs and `--plan-only`. A dry run skips cleanup. Interactive
merge confirmation also triggers immediate cleanup under the issue lock. After
the hook, dirty workspaces remain with their branches and an operator notice.

`<runsDir>/issue-N/cleanup.json` records a successful hook step. It prevents
repetition during partial cleanup retries, but never replaces fresh merge
verification. Hook output and diagnostics enter `cleanup.log` beside that
receipt. A corrupt receipt or missing hook directory requires manual inspection.

Use an idempotent script that touches only issue-scoped resources and tolerates
missing resources. Exit non-zero when resource cleanup is incomplete. Never
remove Patchmill worktrees, branches, PRs, run state, or lock files from the
hook. See [Run-once](/using-patchmill/run-once/#supervision-and-cleanup) for
triggers and retry behavior.

## Selection hook

The optional top-level `selectionHook` names a script that sets the order in
which Patchmill starts eligible issues. Omit it to start the oldest issue first.
A non-string value fails with `Invalid type for selectionHook`. An empty string
fails with `Invalid value for selectionHook: use a script path, or omit it`.

Patchmill ships a script for the usual order, and `patchmill init` installs it.
This line turns it on:

```json
{
  "selectionHook": ".patchmill/workflow-scripts/selection/by-milestone.mjs"
}
```

It ranks the issues with these keys. Each key counts only when the keys before
it are equal:

1. Open milestones with a due date, earliest first. Then open milestones without
   a due date. Then issues without an open milestone.
2. The milestone title, so that the issues of one milestone stay together.
3. The highest priority label: `priority:critical`, `priority:high`,
   `priority:medium`, `priority:low`, then none.
4. Creation time, oldest first. Then issue number.

Patchmill still decides which issues can start. It checks status, dependencies,
issue locks, and planning pull requests, and it keeps In Progress issues before
Ready issues. The hook can only order the eligible issues. It runs only when two
or more issues are eligible, and not for `--issue N`. In control-plane mode, the
control plane assigns the oldest eligible issue and does not use the hook.

The Queue view of the web board also runs the hook. See
[The web board runs the hook too](#the-web-board-runs-the-hook-too).

### Write a selection hook

A relative path resolves from the repository root, and the script runs there.
Patchmill starts a `.js`, `.mjs`, or `.cjs` file with its own Node.js, and any
other file with `bash`. The script needs no executable bit. To use another
language, start your program from a short Bash script.

The script gets the eligible issues on stdin, oldest first:

```json
{
  "issues": [
    {
      "number": 41,
      "title": "Add login",
      "status": "ready",
      "labels": ["agent-ready", "priority:high"],
      "createdAt": "2026-11-02T08:00:00Z",
      "milestone": {
        "title": "v1.2",
        "state": "open",
        "dueOn": "2026-12-15T00:00:00Z"
      }
    }
  ]
}
```

`status` is `ready` or `inProgress`. `milestone` is `null` when the issue has
none. Its `state` is `open` or `closed`, and `dueOn` is `null` without a due
date. A later release can add fields, so ignore fields that you do not know.
Issue titles, labels, and milestone titles are untrusted text.

The script exits with status 0 and prints only one JSON object to stdout. It can
print messages to stderr:

```json
{
  "order": [
    { "issue": 41, "reason": "milestone v1.2, priority:high", "group": "v1.2" }
  ]
}
```

Each entry needs the issue number and a short `reason`. `group` is an optional
heading, for example a milestone. Patchmill shows each text on one line and cuts
it at 200 characters. An eligible issue that is not in `order` comes last.

This complete hook puts issues with the label `urgent` first. The other issues
stay oldest first:

```js
import { text } from "node:stream/consumers";

const { issues } = JSON.parse(await text(process.stdin));
const urgent = (issue) => issue.labels.includes("urgent");
const order = [
  ...issues.filter(urgent),
  ...issues.filter((issue) => !urgent(issue)),
].map((issue) => ({
  issue: issue.number,
  reason: urgent(issue) ? "urgent" : "oldest first",
}));
console.log(JSON.stringify({ order }));
```

Run `patchmill run-once --dry-run` to test the hook. The `Selection` row shows
the reason for the selected issue.

### The web board runs the hook too

The [Queue view](/using-patchmill/run/#see-the-order-on-the-web-board) of
`patchmill serve` runs the script to show the order. It can run it two times for
one view:

- **The ranking run** gets the eligible issues, as in a run. Its answer gives
  the order and the reasons.
- **The groups run** gets all issues that are not started, also those that
  cannot start yet. Each one has the status `ready`. The board uses only the
  `group` values and their order. This run never changes which issue Patchmill
  starts.

The server runs the script again only when its input or the script file changes,
or 5 minutes after a failure. A change in a file that the script imports counts
only after the next change of the input, or a restart of the server.

The script runs with the environment of the server. Use only a script that you
trust. The script must not change anything, and it must be safe to run many
times.

### When the hook fails

A failed hook does not stop the run. Patchmill prints one warning,
`Selection hook failed: <cause>; using oldest first.`, when:

- the script does not exist, or exits with a status other than 0;
- the script takes more than 60 seconds. Patchmill then stops it and its child
  processes;
- stdout is not valid JSON, has the wrong shape, is longer than 10 million
  characters, or names no eligible issue;
- Patchmill cannot read the milestones from the host.

`patchmill doctor` warns when the script does not exist.

## Skills and Pi

`skills` contains `triage`, `planning`, `implementation`, and `retro`, and the
optional `selection`. Each value names a directory with a `SKILL.md` file. Put
repository procedures in skills and `AGENTS.md`, not extra configuration keys.

`skills.selection` (default `null`) is deprecated, and a later release will
remove it. Use a [Selection hook](#selection-hook) instead: it gives the same
order each time and costs no tokens. `run-once` and `run` print a warning when
the key is set. When `selectionHook` is also set, Patchmill ignores the skill.

`skills.selection` names a Selection skill. When at least two issues can start,
automatic selection asks the skill to rank them, then starts the first one.
Patchmill still checks dependencies, planning gates, and active runs, and it
keeps In Progress issues before Ready work. The skill runs read-only, for at
most 15 minutes, or `pi.timeoutMinutes` if that is shorter. If the skill fails
or returns no usable order, selection uses oldest first and prints a warning.
With `null`, selection is oldest first.

The example skill `.patchmill/skills/patchmill-issue-selection` ranks by
milestone due date, then by `priority:critical`, `priority:high`,
`priority:medium`, and `priority:low`, then by age. To use another order, copy
it and edit the copy. `run-once --dry-run` shows the reason for the selected
issue in its `Selection` row.

`pi.agentDir` defaults to `.patchmill/pi-agent`.

`pi.timeoutMinutes` is the optional Session cap. The default is `null`: phase
sessions have no wall-clock limit, and the Stall policy stops a stuck unattended
session. A number sets a cap in minutes. It must be greater than 0 and at most
35791, or Patchmill rejects the configuration. About 5 minutes before a cap
ends, Patchmill asks the agent to start no new work and hand off. Triage has no
Stall policy, so without a cap a triage session stops after 90 minutes.

Patchmill sets `timeoutMs` and `checkpointBeforeDeadlineMs` in
`<agentDir>/extensions/subagent/config.json` before each session, and keeps the
other keys of that file. Subagents get the Session cap, or the largest deadline
that pi-subagents accepts (about 24.8 days) when no cap is set. A single async
child gets a "checkpoint and stop" message 5 minutes before its deadline. A
foreground child, a resumed run, and an async chain or parallel step get no such
message. The managed `reviewer` and `patchmill-implementation` agents carry the
same `timeoutMs`, so a resume or a chain step of these agents gets it too. Other
agents keep the pi-subagents default of 30 minutes on a resume and in an async
chain or parallel step. Patchmill owns these two keys and replaces an operator
value for them. `checkpointBeforeDeadlineMs` is a fail-closed key of
pi-subagents: while it is in the file, an invalid value of another key there
stops pi-subagents from loading, instead of a logged fallback.

Upgrade note: a configuration that `patchmill init` wrote earlier has
`"timeoutMinutes": 90`. That value keeps a 90-minute cap, which now also limits
subagents. To turn the cap off, set it to `null` or remove the key. A missing
key gets the default, `null`.

`pi.commandTimeoutMinutes` defaults to 20. It is the timeout that an agent
`bash` call gets when it sets none. `pi.maxCommandTimeoutMinutes` defaults
to 25. It is the longest timeout that an agent `bash` call can get. A longer
request gets the cap. Set a value to `0` to turn that limit off. The default
must not be longer than an enabled cap. The limits also apply in subagent
sessions.

`pi.stallStopMinutes` defaults to 10. When an unattended planning or
implementation session and its subagent sessions show no activity for this time,
Patchmill stops the turn and asks the agent to continue another way. A running
`bash` call inside its timeout is not quiet. `pi.maxStalls` defaults to 3. A
Command timeout and a stall stop both count as a Stall. When the number of
Stalls reaches `pi.maxStalls`, Patchmill stops the Run attempt at Needs Info. A
second Stall of the same command also stops it. Set a value to `0` to turn that
limit off.

Run `patchmill auth` to configure provider credentials and choose a default
model in `pi.agentDir`. The command verifies the provider and returns to the
shell without opening Pi chat. See
[Skills configuration](/guides/skills-configuration/).

## Full defaults

```json
{
  "host": { "provider": "github-gh", "login": "", "trustedAuthors": [] },
  "labels": {
    "ready": "agent-ready",
    "inProgress": "in-progress",
    "needsInfo": "needs-info",
    "done": "agent-done",
    "unsuitable": "agent-unsuitable",
    "requireSpecApproval": "require-spec-approval",
    "skipSpecApproval": "skip-spec-approval",
    "requirePlanApproval": "require-plan-approval",
    "skipPlanApproval": "skip-plan-approval",
    "includeSystemDesignPage": "include-system-design-page"
  },
  "paths": {
    "specsDir": "docs/specs",
    "plansDir": "docs/plans",
    "worktreeDir": ".worktrees",
    "runsDir": ".patchmill/runs"
  },
  "git": { "baseBranch": null },
  "skills": {
    "triage": ".patchmill/skills/patchmill-issue-triage",
    "planning": ".patchmill/skills/patchmill-planning",
    "implementation": ".patchmill/skills/patchmill-implementation",
    "retro": ".patchmill/skills/patchmill-retro",
    "selection": null
  },
  "pi": {
    "agentDir": ".patchmill/pi-agent",
    "timeoutMinutes": null,
    "commandTimeoutMinutes": 20,
    "maxCommandTimeoutMinutes": 25,
    "stallStopMinutes": 10,
    "maxStalls": 3
  },
  "workflow": {
    "specApproval": { "required": false },
    "planApproval": { "required": false }
  },
  "draftPullRequests": { "planning": false, "implementation": false },
  "retro": { "unattended": "off" },
  "review": { "maxRounds": 5 },
  "run": {
    "triageIntervalMinutes": 5,
    "conflictRetryMinutes": 30,
    "idleBackoff": { "initialSeconds": 60, "maxSeconds": 900 },
    "errorBackoff": { "initialSeconds": 30, "maxSeconds": 1800 },
    "waitBackoff": { "initialSeconds": 60, "maxSeconds": 900 }
  }
}
```

`init` leaves valid existing configuration unchanged. Invalid configuration
fails rather than being repaired. Commit shared configuration and installed
skills. Keep credentials and run output local. After changes, run
`patchmill doctor`. That command includes a real Pi smoke prompt.
