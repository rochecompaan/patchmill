# Patchmill

Patchmill coordinates agent-driven software work while preserving explicit
safety, policy, and human-control boundaries.

## Language

**Spec gate**: A required pause until a human merges the specification pull
request, or approves it without a PR in an Interactive Issue run, which puts the
document on the pushed implementation branch. Review approval alone does not
unlock it. _Avoid_: Approval label

**Plan gate**: A required pause until a human merges the implementation-plan
pull request, or approves it without a PR in an Interactive Issue run, which
puts the document on the pushed implementation branch. Review approval alone
does not unlock it. _Avoid_: Approval label

**Approval choice**: The decision whether the Spec gate or the Plan gate applies
to one issue. A label on the issue makes it, or else the repository
configuration. A stage that already started keeps its choice. It selects a gate
and never grants approval. _Avoid_: Approval label, approval setting

**Planning review**: A fresh reviewer's adversarial assessment of the planning
documents in its scope, against the issue, the existing codebase, and each
other. Its scope is a specification, a plan, or both. It supplies evidence, not
human approval of a Spec gate or Plan gate. _Avoid_: Builder check, Planner
self-review

**Plan review**: A Planning review whose scope includes an implementation plan.
_Avoid_: Plan gate, Planner self-review

**Review boundary**: A point where planning documents leave the planner: a Spec
gate, a Plan gate, an interactive submission, or the start of implementation.
Each document that crosses one needs a current Planning review. _Avoid_: Review
gate

**Sub-issue**: An issue whose host records a parent issue in the same
repository: a native sub-issue on GitHub, or a leading `Part of #N` body line on
Forgejo and Gitea. _Avoid_: Child issue, slice

**Parent spec**: The newest specification of a Sub-issue's parent on the base
branch. It is the approved system design that the Sub-issue's own spec extends
and never changes. _Avoid_: Inherited spec, shared spec

**System design page**: One optional HTML page beside an issue's spec. It is a
guide to the system design: its five tabs show what the issue changes, and help
a developer to read the spec, the plan, and the code. Planning makes it when the
issue has the `include-system-design-page` label, or when the maintainer asks
for it. _Avoid_: Design page, Planning review, Spec explainer, Visual
explanation

**Planning pull request**: A pull request for documents that must merge before
the next required stage. It does not complete the issue. _Avoid_: Implementation
PR

**Issue branch**: The implementation branch for one issue. Ungated planning
documents and documents approved without a PR in an Interactive Issue run
accompany its code. Required planning gates otherwise use separate branches.
_Avoid_: One branch for every stage

**Issue document**: A spec, plan, system design page, mockup, or old show-me or
explainer page of one issue, read from a committed Git ref of its Issue branch
or of the base branch. The web API calls its entry an `Artifact`. _Avoid_: Issue
file, attachment

**Planning branch**: The branch that holds a required gate's planning documents
and is the head of its Planning pull request when one opens. Its name carries
the issue number, a title slug that is fixed when the issue's first Planning
branch is created, and its stage. _Avoid_: Spec worktree, gate branch

**Linked pull request**: An open pull request whose head is an Issue branch or
Planning branch of one issue, in the repository that Patchmill pushes to. Its
target branch does not matter. Triage skips an issue that has one. _Avoid_:
Associated pull request, a pull request that only mentions the issue

**Run-once workflow**: The atomic processing of one selected issue from claim
through its terminal or resumable outcome. _Avoid_: Run loop, Runner

**Runner**: The long-lived `patchmill run` process of one clone. It decides when
a Run-once workflow may start and applies capacity, budget, and operator policy
between issue runs. _Avoid_: Coordinator, worker

**Runner shell**: The part of a Runner that owns its lifetime: the Lifetime
lock, stop signals, the loop, and backoff. It sees only Pass results. _Avoid_:
Run loop

**Triage gate**: The part of a Runner that decides when triage may run. _Avoid_:
Triage schedule

**Work source**: The part of a Runner that does one pass of unattended work and
reports a Pass result. _Avoid_: Work queue

**Pass result**: What one Work source pass tells the Runner shell to do next:
continue, back off, or stop for operator action. _Avoid_: Normalized run
outcome, Run-once outcome

**Lifetime lock**: A lock that a Runner holds for its whole life, so that one
clone and its worktrees have at most one Runner. _Avoid_: Issue lock, Console
session lock

**Control plane**: The `patchmill serve` process and its database in
control-plane mode. It is the single authority for the Issue copy, the Status
changes, and the Assignments of one repository. It only reads the repository and
never runs workflows. _Avoid_: Server, hub

**Issue copy**: Patchmill's stored copy of the repository's issues and their
comments. Local state mode keeps one per checkout. The Control plane keeps one
for all runners, with dependency links and open pull requests, downloaded on
each poll and on request. It can be up to one poll interval old. _Avoid_: Cache,
mirror

**Status change**: One workflow status record of an issue: status, time, and
optional run ID, summary, cost, warnings, and question URL. Status changes are
only ever appended. _Avoid_: Label change, state update

**Issue revision**: An opaque value that changes with every Status change of an
issue. A status write must carry the revision that the writer read, so a stale
writer cannot overwrite a newer status. _Avoid_: Version, ETag

**Triage lock**: The right to run triage for one repository in control-plane
mode, held by one Runner or person at a time. It has a lease, so a lock whose
holder stops is freed. A Triage gate decides when its Runner asks for it.
_Avoid_: Triage mutex, triage slot

**Assignment**: A record in the Control plane that one Runner owns one issue.
Its state is active, completed, or abandoned, and its mode is unattended or
interactive. An active Assignment can be paused. It stays with its Runner until
the merge and cleanup, or until it is abandoned. _Avoid_: Lease, slot

**Runner capacity**: The largest number of active Assignments that one Runner
name may hold, unattended and interactive together. The Control plane enforces
it. _Avoid_: Slots, concurrency

**Issue selection**: In control-plane mode, the choice of the issue that a
Runner works on next. The Runner asks only when none of its own Assignments can
run. The Control plane selects the oldest eligible issue and makes the
Assignment in one transaction. _Avoid_: Selection skill, Issue ranking

**Event ledger**: The canonical durable ordered record of normalized Patchmill
lifecycle, control, usage, approval, failure, quarantine, and notification
facts. It is the source for runner policy and audit history, but excludes raw Pi
conversations and detailed workflow checkpoints. _Avoid_: Console log, Pi
session log, Run recovery state

**Ledger event**: An immutable, versioned, past-tense domain fact recorded in
the Event ledger. Corrections are later Ledger events rather than edits to
history. _Avoid_: State snapshot, Log line

**Ledger position**: The monotonic place at which a Ledger event committed in
one Event ledger. It defines local event order; timestamps do not. _Avoid_:
Timestamp, Event identity

**Workflow definition**: A YAML file in the repository that lists the Workflow
steps of one workflow. A run uses a copy from one commit of the base branch.
_Avoid_: Pipeline, workflow script

**Workflow step**: One unit of a Workflow definition: a `run`, `prompt`, `ask`,
or `wait`. Text about workflows can say "step". _Avoid_: Phase, stage, node

**Workflow step exit**: A named way for a Workflow step to end. It leads to
another Workflow step or ends the run with a status. An exit code, the agent, or
the maintainer chooses it. _Avoid_: Transition, outcome

**Workflow guard**: An optional Bash check of a Workflow step exit. The workflow
engine refuses the exit when the check fails. _Avoid_: Gate, condition

**Workflow step visit**: One start of a Workflow step in a run, with a number. A
repeated check, a repeated question, and a resume stay in the same visit. A
request to end a step names the visit that it answers. _Avoid_: Run attempt,
retry

**Workflow run state**: The file that holds the current Workflow step, history,
and values of one run on the workflow engine. It decides where the run resumes;
the Event ledger holds only its history. _Avoid_: Event ledger, checkpoint

**Issue run**: One logical issue-processing lifecycle, from initial selection
through any resumptions to a terminal outcome. A Needs Info stop is an Issue run
end, but the Issue run can resume after it, so one Issue run can have more than
one Issue run end. _Avoid_: Run attempt

**Run attempt**: One process entry into the run-once workflow for an Issue run.
A later Run attempt may resume the same Issue run. _Avoid_: Issue run

**Retro**: An agent's review of the session files of one ended Issue run, over
the Run attempts that no earlier Retro covers. It suggests changes to the agent
environment and can file or comment on `retro` issues. It never changes the
issue's outcome. Each Issue run end has at most one Retro. _Avoid_:
Retrospective phase, post-mortem

**Issue run end**: The merge of an issue's implementation pull request, or a Run
attempt that stops with Needs Info after at least one phase session. A ready
pull request, a gate wait, or a pause is not an Issue run end. _Avoid_: Issue
end

**Retro source map**: The list that Patchmill gives a Retro of each session file
and run record of the Run attempts that it covers, with its role, model, and
token use. _Avoid_: Log index

**Helper command**: A `patchmill` command that a workflow script or agent calls
for data or state that only Patchmill has, for example `patchmill cost`. It
answers a question or records Patchmill state. It never changes the forge,
except the status labels and status comments that labels mode uses to record a
Status change. _Avoid_: Helper script, Kernel command

**Conflict resolution**: An implementation session for a Done issue whose open
implementation pull request conflicts with the base branch. The conflict search
selects it, or its attempt record resumes it. Its agent merges the base into the
Issue branch without a force push, and changes nothing else. It ends at Done or
Needs Info. _Avoid_: Rebase run, conflict phase

**Interactive Issue run**: An Issue run that takes human input through a console
instead of issue comments. It uses the same Run-once workflow.

**Issue thread**: The chronological view of an Issue run's main-agent messages,
tool calls, and progress. Dividers distinguish its Run attempts and workflow
steps. _Avoid_: Event ledger, Subagent transcript

**Issue update**: One ordered change to an issue page's header or Issue thread
that the web server sends to a live subscriber. It is not durable, and its ID
orders updates only inside one server process. _Avoid_: Ledger event, Thread
event

**Console session**: The Pi session that holds the maintainer's conversation for
one or more Interactive Issue runs. It never decides a phase.

**Console agent**: The agent in the Console session. It plans with the
maintainer, calls Patchmill tools, and makes the pull request changes that the
maintainer asks for during a Review wait. During a Guidance wait, it discusses
the worker's question with the maintainer and sends the agreed answer. After a
run ends, it explains a stop and resolves the problem when the maintainer
agrees. It can start the Issue run of an issue when the maintainer agrees to
start that issue. It never chooses a phase.

**Web session**: One Pi RPC process, started by `patchmill serve`, that drives a
Run attempt of an Interactive Issue run from the issue's web page. Every browser
on that page shares it. Pausing the Web session stops the process. The run state
and Console session remain, so a later Web session or terminal console can
continue the Issue run. _Avoid_: Web chat, browser session

**Console session lock**: A lock that the terminal console or a Web session
holds for its whole life, so only one process writes an issue's Console session.
_Avoid_: Issue lock

**Session hub**: The part of `patchmill serve` that holds at most one Web
session per issue, its input queue and its open question. _Avoid_: Session
manager

**Public origin**: The one `http` or `https` origin, set with `--public-origin`
or `PATCHMILL_SERVE_PUBLIC_ORIGIN`, where people open a `patchmill serve` board
through a reverse proxy. The board accepts it in addition to its bound
addresses. It has no path. _Avoid_: External URL, root URL, forwarded host

**Presence**: The names of the people who have an issue page open in one
`patchmill serve` process, taken from the open event streams of that issue,
together with per-stream Attendance. Each name counts once. A name is a label,
not an identity. Presence is not stored, and a presence update is not an Issue
update. _Avoid_: Viewers, online users

**Attendance**: Whether a browser tab with an open live issue event stream is
currently visible and focused on that issue. Reported per stream connection and
used to suppress desktop notifications while the maintainer is already looking
at the issue. _Avoid_: Focus state, read receipt

**Run wait**: An open wait for human input recorded on an active Interactive
Issue run in `progress.json` (`question`, `guidance`, `gate`, `review`,
`supervisor`, or `dialog`), with a short plain reason, start time, and whether
only the terminal console can answer it. Removed when the wait ends or the run
exits. _Avoid_: Pending prompt, alert

**Board event stream**: The server-sent event stream (`GET /api/events`) that
pushes wait-list changes (`waits`) and delayed notification triggers (`notify`)
to web pages that do not hold a live issue event stream. Live issue pages
receive the same events multiplexed onto `/api/issues/:n/events`. _Avoid_:
Global stream, notification socket

**Typing signal**: A short-lived note from a browser that a named person types
in the issue page composer. It ends when the message is sent, after a few
seconds without a new signal, or when the person leaves the page. _Avoid_:
Typing event

**Review wait**: The part of an Interactive Issue run after the implementation
pull request is verified and labeled `agent-done`, and before it is merged. The
pull request can be ready or, after a Draft handoff, a draft.

**Guidance wait**: The part of an Interactive Issue run after the implementation
worker stops with `needs-input` and before the maintainer's answer goes to it.
The worker also uses it to ask the Open decisions of the Implementation review.
The run stays open. The answer resumes the same worker in the same Issue run. A
Guidance wait is not an Issue run end. _Avoid_: Blocked run

**Draft handoff**: The end of implementation in which the worker puts the
closing reference in the pull request body but keeps the pull request as a
draft. Unattended runs do it when `draftPullRequests.implementation` is set.
Interactive runs do it when the pull request is a draft, and Patchmill then asks
the maintainer whether to mark it ready. A Conflict resolution of a draft does
it too. A human marks a kept draft ready. _Avoid_: Draft mode, WIP PR

**Implementation review**: The `pr-review-loop` runs that implementation makes
on its published pull request. Each round starts a fresh reviewer, up to
`review.maxRounds` rounds. The loop fixes what it finds and returns its Open
decisions. _Avoid_: Final review, independent review

**Open decision**: A review item that the loop does not settle without a person,
such as a serious finding that it wants to skip or a fix that goes against the
system design. It has a recommendation, and it stays open in the Review evidence
until the maintainer answers or a later change removes the problem. _Avoid_:
Agent ruling, approval request

**Fix check**: One fresh review of only the fixes that no reviewer has seen, at
the end of a review run or after the maintainer's answers. It is not a round.
_Avoid_: Extra round

**System design baseline**: The document that the reviewers compare the finished
change with: the approved System design page, else the spec, else the issue,
else the pull request description. _Avoid_: Design baseline, design review

**Handover**: The visible part of the Review evidence: the Open decisions, what
to try, the differences from the system design, what was left out, and a count
of what was handled without the maintainer. _Avoid_: Review summary

**Agent ruling**: The old form of an unanswered review item, from versions
before Open decisions. The next review run on the pull request sorts it again.
_Avoid_: Auto-decline

**Review evidence**: The section between the `pr-review-loop` markers in a pull
request body. It starts with the Handover. Its review log records each round,
finding, decision, and validation result, and links each round's report comment.
_Avoid_: Review summary

**Result block**: The final fenced `json` block, with `status` and `summary`,
that ends the last message of a phase session. It gives the phase result.
Without it, only repository facts can show that implementation is done.
Interactive planning ends with a submission instead. _Avoid_: Result JSON, final
answer

**Result reminder**: The one message that Patchmill sends in the same
conversation when a phase session ends normally without a Result block. It is
not sent after a crash, a timeout, or an abort. _Avoid_: Retry, re-run

**Normalized run outcome**: The small runner-facing result of one Run attempt —
completed, no work, deferred, cancelled, or failed — produced from a rich
Run-once workflow result. _Avoid_: Pipeline status

**Provider failure**: An assistant message that Pi recorded with
`stopReason: "error"`, because the model provider refused or failed the request.
Its text is the provider's error message, or a fixed text when that is empty.
Its kind is a refused sign-in, a usage limit, or other. An aborted reply is not
a Provider failure. _Avoid_: auth error, Pi crash

**Quota wait**: The part of a Run attempt in which a phase session waits for the
model provider's usage limit to reset. The same session continues at the end of
the wait, unless the maintainer stops the run or closes the console first. The
attempt keeps its lock, and the issue stays In Progress. Patchmill starts one
only when the Provider failure gives a near reset time. _Avoid_: Budget wait,
retry, backoff

**Pi session log**: A raw, potentially sensitive Pi execution transcript used as
evidence and as input when normalizing usage. It is not a runner policy or audit
source after ingestion. _Avoid_: Event ledger

**Unpriced usage**: Usage that Pi recorded with non-zero tokens and a cost of
exactly zero, for example from a subscription-billed model. Cost reports show it
as unpriced, and a dollar sum that leaves it out as partial. A cost that Pi did
not record is unavailable, not unpriced. _Avoid_: free usage, $0 usage

**Usage-data fault**: Pi usage evidence that Patchmill cannot turn into a
trusted usage fact, because it is missing, malformed, or conflicting. Patchmill
records it as a Ledger event and never as usage with zero cost. _Avoid_: usage
error, $0 usage

**Command timeout**: The time limit that Patchmill gives one agent `bash` call
in a phase session, Console session, or Web session of an Issue run, or in a
subagent session that one of them starts. A call without a timeout gets the
configured default, and a longer request gets the configured cap. When it fires,
Pi stops that command, and the agent continues. _Avoid_: Session timeout, stall
stop

**Setup hook**: An optional Bash script in the repository that Patchmill runs
once in each issue worktree before the first phase session there, to install
dependencies. A failure does not stop the run; the envelope tells the agent to
fix it. _Avoid_: setup command, install step

**Shared script**: A `bash` script that Patchmill ships in
`.patchmill/workflow-scripts/` for a forge action or check of a workflow step,
with one version for each forge. It works on forge and Git state. A Patchmill
helper command, unlike it, gives data or state that only Patchmill has. A
repository can copy or replace it. _Avoid_: Helper command, hook

**Stall**: A Command timeout or a Stall stop in an unattended planning or
implementation session or one of its subagent sessions. A few Stalls are
recoverable. The configured maximum, or a second Stall of the same command,
stops the Run attempt at Needs Info. _Avoid_: Hang, timeout

**Stall stop**: Patchmill stops the current turn of an unattended planning or
implementation session after the session and its subagent sessions show no
activity for the configured time, outside a running `bash` call. Unless it is
the last allowed Stall, the agent continues in the same session. _Avoid_:
Session timeout, Command timeout

**Session cap**: The optional wall-clock limit of one phase session or triage
session, set by `pi.timeoutMinutes`. There is none by default. A triage session
without one gets a built-in backstop. A Selection skill session has a 15-minute
limit, or the Session cap when that is smaller. Subagents of a capped session
get the same limit as their default deadline. _Avoid_: Session timeout, time
limit

**Cap warning**: The message that Patchmill sends to a capped Pi RPC phase
session 5 minutes before its Session cap, at most once per Pi process. It tells
the agent to start no new work, wait for its subagents, and hand off. The first
spawn of a Console worker gets the pi-subagents checkpoint instead. _Avoid_: Cap
checkpoint, timeout warning

**Budget window**: A daily or weekly period in the configured timezone. All
committed model usage that occurred in the period counts toward its selection
limits. _Avoid_: Billing period

**Budget wait**: Runner activity in which desired mode remains running but
Patchmill cannot select another Issue run because a Budget window has reached a
limit. _Avoid_: Pause, Drain

**Selection gate**: The pre-run check that desired mode, Budget windows, and
host-retry state allow one Run-once workflow to start. _Avoid_: Budget check,
throttle

**Selection hook**: The optional script in the repository, set by
`selectionHook`, that sets the order of the eligible issues in automatic
selection. It gets the issues as JSON and returns the order, with a reason and
an optional group for each issue. It only orders issues that the kernel already
found eligible. The Queue view also asks it for the groups of issues that cannot
start yet. _Avoid_: Selection gate, priority gate, Shared script

**Selection skill**: The deprecated predecessor of the Selection hook, set by
`skills.selection`: a project-written skill that ranks the eligible issues in an
agent session. Patchmill ignores it when a Selection hook is set. _Avoid_:
Selection gate, priority gate

**Issue ranking**: The eligible issues in the order in which Patchmill starts
them, each with a reason. A Selection hook or a Selection skill makes it, and
the kernel puts In Progress issues first. A failed Issue ranking falls back to
oldest first. _Avoid_: Work queue

**Queue view**: The view of the web board that shows the Issue ranking: started
issues, then the eligible issues in their order, each with its reason, and the
issues that cannot start yet with what they wait for. _Avoid_: Work queue,
backlog

**Operator control**: A maintainer instruction that changes runner intent, such
as pause, resume, drain, or shutdown. _Avoid_: Workflow action

**Desired mode**: The runner's durable operator intent, either running or
paused, independent of its current activity. _Avoid_: Activity state

**Runner activity**: The runner's observed current condition, such as idle,
executing, waiting, or faulted, reported separately from desired mode. _Avoid_:
Desired mode

**Drain**: An operator control that lets the active issue run finish, persists a
paused desired mode, and then stops the runner cleanly. _Avoid_: Pause, shutdown

**Quarantine**: A durable issue state that excludes repeatedly failing work from
selection until an operator intervenes. _Avoid_: Backoff, pause
