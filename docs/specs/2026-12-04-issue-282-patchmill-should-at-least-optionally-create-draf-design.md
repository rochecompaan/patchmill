# Open planning and implementation pull requests as drafts on request

Issue: [#282](https://github.com/rochecompaan/patchmill/issues/282)

## Intent

Some maintainers want to review an agent-authored pull request themselves before
other reviewers see it. A draft pull request does this: the host shows that the
work is not ready for review, and it cannot merge until a human marks it ready.

Patchmill must open planning and implementation pull requests as drafts when the
repository or the maintainer asks for it. A human marks a draft ready for
review. Patchmill does not change a draft back to ready by itself in unattended
runs.

## Agreed scope

These decisions come from the issue and the planning conversation with the
maintainer:

- Both planning pull requests (specs and plans) and implementation pull requests
  can open as drafts.
- Two opt-in configuration keys control the unattended behavior:
  `pullRequests.draft.planning` and `pullRequests.draft.implementation`. Both
  default to `false`. The default behavior stays as it is now: ready for review.
- Unattended runs (`run-once`, `patchmill run`) follow the configuration.
- Interactive runs (Console and Web session) ask the maintainer. The configured
  value is the default answer: its option comes first.
- For a planning pull request, the planning approval dialog gets one more
  option: "Approve and open a draft planning PR".
- For an implementation pull request, Patchmill asks at the end of
  implementation, just before the pull request goes to review. The options are
  "Mark ready for review" and "Keep as draft".
- GitHub uses the native draft state. Forgejo and Gitea use the `WIP:` title
  prefix.
- In the Review wait, the maintainer can ask the Console agent for changes and
  later ask it to mark the draft ready. This needs no new workflow in the
  Console extension.

## Current behavior

**Implementation pull requests already start as drafts.** The implementation
skill (`skills/patchmill-implementation/SKILL.md`, "Commit and publish") opens a
draft with `gh pr create --draft`, or a `WIP:` title on Forgejo. After the
checks pass, it replaces `Refs #N` with `Closes #N` and marks the pull request
ready (`gh pr ready`, or `tea pulls edit --title` without the prefix).

**The kernel rejects a draft.** `pullRequestGaps` in `src/kernel/verify.ts` adds
"The pull request is a draft." for an implementation pull request. The issue
then stops with Needs Info. `isReviewWait` in `src/kernel/review-wait.ts`
requires `!pr.draft`, so an interactive restart with a draft does not resume the
Review wait.

**Planning pull requests open ready.** The planning skill
(`skills/patchmill-planning/SKILL.md`, "Planning pull requests") says "Do not
add `--draft` or a `WIP:` title". In an interactive run, the planning approval
dialog (`renderPlanningDialog` in `src/console/planning-dialog.ts`) offers
"Approve and open a planning PR". The `patchmill_submit_planning_result` tool
(`src/console/tools.ts`) maps it to `planningApproval: "pr"`. Verification then
finds no pull request, and `verifyPlanningApproval`
(`src/kernel/chat-approval.ts`) returns "The maintainer chose PR. …" as
feedback. The planning agent opens the pull request and submits again.

**Merge detection already works for drafts.** `derivePhase`
(`src/kernel/phase.ts`) and the gate checks look for the state `merged`. A host
does not merge a draft. A human marks it ready first, then merges it. The
`draft` flag has no effect on the merged state. Both host adapters already
report `draft`: GitHub from `isDraft`, Forgejo from `draft` or a `WIP:`/`Draft:`
title prefix (`mapPull` in `src/host/forgejo-tea.ts`).

**The Console can ask outside a tool call.** The Console and the Web session run
the same Pi extension (`src/console/extension.ts`). Pi documents that
`ctx.ui.select` works in TUI and RPC modes (`docs/rpc-extension-ui.md`). The Web
session forwards `extension_ui_request` to the browser
(`src/web/session/web-session.ts`).

## Goals

- An opt-in configuration opens planning and implementation pull requests as
  drafts in unattended runs.
- Interactive runs ask the maintainer, with the configured value first.
- The kernel accepts a draft implementation pull request when a draft was asked
  for. It still rejects an unfinished draft.
- The Review wait works with a draft. The maintainer can ask for changes and
  later ask the Console agent to mark it ready.
- Planning gates still pass when the planning pull request started as a draft.

## Non-goals

- Patchmill does not mark a kept draft ready later by itself.
- No per-issue or per-label setting. Issue #337 (per-workflow configuration) can
  move or extend these keys later.
- No change to the merge-conflict search. A Conflict resolution keeps the pull
  request's current state (see "Conflict resolution of a kept draft").
- No new Web UI component. The existing select dialog shows the new options.
- No new wording for the end-of-run line "PR ready · not merged" in
  `src/console/run-end.ts` and the warning `MISSING_RESULT_WARNING`, and the
  run-result label `"PR ready"` in `src/kernel/run-once.ts`. A kept draft shows
  the same line. This is a known wording gap.

## Anti-goals

- An unfinished implementation (a draft that still says `Refs #N`) must never
  count as complete.
- The default behavior must not change for a repository without the new keys.
- An unattended run must never wait for a human answer.

## Design

### Configuration

Add one section to `PatchmillConfig` in `src/config/config.ts`:

```json
{ "pullRequests": { "draft": { "planning": false, "implementation": false } } }
```

Add both paths to the schema as `boolean`. Unknown keys stay rejected. The
README configuration example and its key list describe both keys.

### Configuration documentation

The README configuration example and the site page
`site/src/content/docs/getting-started/configuration.md` document both keys.

### Planning pull requests

**Unattended.** When `pullRequests.draft.planning` is `true` and the stage
requires a planning pull request, the run envelope states it in the Gate fact:
"required; publish the spec PR as a draft and stop until it is merged" (or
`plan`). The planning skill opens the pull request with `gh pr create --draft`,
or with a `WIP:` title prefix on Forgejo. Without the key, the Gate fact stays
as it is now.

**Interactive.** When the planning gate offers a pull request, the dialog shows
these options:

- Approve and open a planning PR
- Approve and open a draft planning PR
- Approve without a PR (continue now)
- Request changes

When `pullRequests.draft.planning` is `true`, "Approve and open a draft planning
PR" comes first, then "Approve and open a planning PR". The tool maps the draft
option to a new `planningApproval` value `"pr-draft"`. `verifyPlanningApproval`
treats `"pr-draft"` like `"pr"`. Its missing-PR feedback says: "The maintainer
chose a draft PR. Open the planning pull request as a draft. …". The interactive
`planningRules` in the envelope say: "Open it only when feedback says the
maintainer chose PR or a draft PR and the PR is missing, then submit again."

The skill reuses an existing planning pull request in its current state.
Patchmill does not check the draft state of a planning pull request: a draft and
a ready planning pull request both wait for the same merge.

### Implementation pull requests

The handoff rule depends on the mode:

| Mode                           | Configuration          | Worker ends with          | Then                     |
| ------------------------------ | ---------------------- | ------------------------- | ------------------------ |
| Unattended                     | `implementation` false | ready PR (as now)         | Done                     |
| Unattended                     | `implementation` true  | draft PR with `Closes #N` | Done; a human marks it   |
| Interactive                    | either                 | draft PR with `Closes #N` | Dialog, then Review wait |
| Unattended Conflict resolution | either, PR is a draft  | draft PR with `Closes #N` | Done; the draft stays    |

**Envelope fact.** The implementation envelope gets a `Pull request handoff`
fact line when a draft handoff applies:

- Interactive: "after the checks pass, put the closing reference in the body but
  keep the pull request as a draft. Do not mark it ready. Patchmill asks the
  maintainer. A pull request that is already ready stays ready."
- Unattended, when `implementation` is true or the session is a Conflict
  resolution of a draft: "after the checks pass, put the closing reference in
  the body but keep the pull request as a draft. Do not mark it ready. A human
  marks it ready for review. A pull request that is already ready stays ready."

Without the fact, the skill's normal ready step applies. The implementation
skill's "Ready" section names this fact as the one exception. The skill's "Merge
conflicts" section changes "Keep the pull request ready" to "Keep the pull
request's current state".

**Verification.** `VerifyInput` gets `draftHandoff: boolean`. When it is `true`,
`pullRequestGaps` does not report a draft. The closing-reference check stays. So
an unfinished draft that still says `Refs #N` still fails. When `draftHandoff`
is `false`, a draft is a gap, as now. `run-once` sets `draftHandoff` to `true`
for an implementation phase when one of these applies:

- the run is interactive;
- `pullRequests.draft.implementation` is `true`;
- the session is a Conflict resolution and the pull request is a draft.

**Conflict resolution of a kept draft.** A maintainer can keep a draft in an
interactive run while the repository config is `false`. The issue is then
`done`. A later unattended Conflict resolution of that pull request must keep
the draft. Without the third rule above, verification would report the draft and
move the issue to Needs Info, or the worker would mark the draft ready without a
human.

**Interactive dialog.** After a verified implementation stops with `done` and
before the Review wait, Patchmill asks when the pull request is a draft:

> Implementation of issue #282 is done and its checks pass. How should pull
> request #NNN go to review?
>
> - Mark ready for review
> - Keep as draft

"Keep as draft" comes first when `pullRequests.draft.implementation` is `true`.
When the pull request is already ready, Patchmill does not ask.

- **Mark ready for review:** Patchmill calls the new host operation
  `markPullRequestReady`, then reads the facts again for the Review wait.
- **Keep as draft:** Patchmill makes no host change.
- **No answer** (the dialog is dismissed, the Console has no UI, or it shuts
  down): Patchmill keeps the draft. This makes no host change, and the Review
  wait still lets the maintainer ask for "ready". The controller passes an
  `AbortSignal` to `select` and aborts it when it closes. In Pi RPC mode, a
  pending dialog ends only through a response, a signal, or a timeout, so
  without the signal a shutdown during the dialog would hang.
- **Host failure** when it marks the pull request ready: Patchmill notifies the
  chat with the reason and continues into the Review wait with the draft.

**Host operation.** `Host` gets
`markPullRequestReady(n: number): Promise<void>`:

- GitHub: `gh pr ready <n>`.
- Forgejo: read the pull request, remove a leading `WIP:`, `[WIP]`, `Draft:`, or
  `[Draft]` prefix from its title, and save the title through the API. Forgejo
  reports `draft` from the title, so the pull request is then ready. When the
  host reports a draft but no known prefix matches (Gitea can configure other
  prefixes), the operation throws. The host-failure path then notifies the chat.
- The fake host sets `draft` to `false`.

### Review wait

`isReviewWait` accepts an open draft that closes the issue. The other rules
stay. An interactive restart then resumes the Review wait with a kept draft, not
a new implementation session. An unfinished draft without `Closes #N` still does
not count.

`reviewWaitMessage` gets `draft: boolean`. For a draft, the first line is "Draft
pull request open for review: URL". One more bullet says: "The pull request is a
draft. When you want it ready for review, tell me to mark it ready."

For an open draft planning pull request, `planningGateComment`
(`src/kernel/comments.ts`) says "The spec pull request is a draft. Mark it ready
and merge it before continuing." instead of "… is ready. Waiting for it to be
merged …".

The Console agent's prompt guidelines in `src/console/tools.ts` change from
"Keep the pull request ready" to: keep the pull request's current state. A ready
pull request stays ready. A draft stays a draft until the maintainer asks to
mark it ready. Then use `gh pr ready <number>`, or remove the `WIP:` prefix with
`tea pulls edit <number> --title <title>` on Forgejo.

### Module ownership

- `src/config/config.ts` owns the keys and their defaults.
- `src/kernel/envelope.ts` owns the agent-facing facts (Gate fact and
  `Pull request handoff`).
- `src/kernel/verify.ts` owns which pull request completes implementation.
- A new module `src/kernel/draft-handoff.ts` owns the interactive decision: ask,
  mark ready on request, and report a host failure. `run-once` calls it once
  before the Review wait. This keeps the new branch out of `run-once.ts`, which
  is already large.
- `HumanChannel` (`src/kernel/human-channel.ts`) gets
  `choosePullRequestReadiness(input: { issue: number; pullRequest: { number: number; url: string }; draftFirst: boolean }): Promise<"ready" | "draft">`.
  `ConsoleController` implements it with the `ui.select` that the extension
  captures at `session_start`. The test `fakeHuman` gets a scripted answer.
- `Host` owns `markPullRequestReady`. The host adapters are the real seam: two
  production adapters and the fake host.

### Frontend design

Frontend design does not apply. The change adds options to existing select
dialogs. It adds no layout, styling, or new component.

### Domain and architecture

This change adds a host operation and one `HumanChannel` method in the existing
single context (`docs/agents/domain.md`). It defines no new boundary. One term
needs a glossary entry: **Draft handoff**. The Review wait definition changes to
include a draft.

## Approaches

1. **Kernel asks at the end of implementation (chosen).** The worker always ends
   with a draft in interactive runs, and the kernel asks before the Review wait.
   The maintainer decides after seeing the finished work. Cost: the kernel needs
   one host write (`markPullRequestReady`).
2. **Ask when implementation starts.** The answer goes into the envelope, and
   the worker marks the pull request ready or not. No host write is needed, but
   the maintainer decides before seeing the work. The maintainer rejected it.
3. **Add the choice to the planning approval dialog.** This misses runs where
   planning ended in an earlier session. It was rejected.

## Acceptance criteria and verification

| Criterion                                                           | Verification                                         |
| ------------------------------------------------------------------- | ---------------------------------------------------- |
| Without the keys, behavior does not change                          | Existing suites pass; config default test            |
| `pullRequests.draft.*` load and reject wrong types                  | `config.test.ts`                                     |
| Unattended planning envelope asks for a draft PR                    | `envelope.test.ts`                                   |
| Planning dialog shows the draft option, in config order             | `planning-dialog.test.ts`                            |
| Draft option maps to `pr-draft` and draft feedback                  | `planning-approval.test.ts`, `chat-approval.test.ts` |
| Implementation envelope states the draft handoff                    | `envelope.test.ts`                                   |
| A draft with `Closes #N` verifies when a draft handoff applies      | `verify.test.ts`                                     |
| A draft with `Refs #N` still fails                                  | `verify.test.ts`                                     |
| Interactive run asks, marks ready on request, keeps draft otherwise | run-once interactive test with `fakeHuman`           |
| Host failure keeps the draft and notifies                           | `draft-handoff` test                                 |
| Review wait accepts a draft with `Closes #N` and names it           | `review-wait.test.ts`                                |
| `markPullRequestReady` runs the right host commands                 | `github-gh.test.ts`, `forgejo-tea.test.ts`           |
| A merged planning PR that started as a draft passes the gate        | existing gate tests (state `merged`); no new test    |
| Unattended config `true`: a draft with `Closes #N` ends done        | `run-once-failures.test.ts`                          |
| A Conflict resolution of a kept draft keeps it and verifies done    | `run-once-conflicts.test.ts`                         |
| Shutdown during the readiness dialog keeps the draft and settles    | `controller.test.ts`                                 |
| The extension passes `ui.select` to the controller                  | `extension.test.ts`                                  |
| Forgejo throws when a draft has no known prefix                     | `forgejo-tea.test.ts`                                |

## Companion artifacts

- `GLOSSARY.md`: [Glossary](../../GLOSSARY.md) adds **Draft handoff** and
  extends **Review wait** to include a draft.

## Visual explanation

The implementation handoff, by mode:

```mermaid
flowchart TD
    W[Worker: checks pass, body says Closes #N] --> M{Mode}
    M -->|Unattended, implementation=false| R1[Worker marks PR ready] --> D1[Verified: done]
    M -->|Unattended, implementation=true| K1[Worker keeps draft] --> D2[Verified: done; human marks ready]
    M -->|Unattended Conflict resolution of a draft| K1
    M -->|Interactive| K2[Worker keeps draft] --> V[Verified: done]
    V --> Q{Already ready?}
    Q -->|yes| RW[Review wait]
    Q -->|no| A{Maintainer: Mark ready / Keep as draft}
    A -->|Mark ready| H[host.markPullRequestReady] --> RW
    A -->|Keep as draft or no answer| RW
    H -.->|host failure: notify| RW
    RW -->|"maintainer: mark it ready"| CA[Console agent: gh pr ready / remove WIP:]
```

The planning approval choice maps to the agent's instruction:

```text
Approve and open a planning PR        -> "pr"        -> agent opens a ready PR
Approve and open a draft planning PR  -> "pr-draft"  -> agent opens a draft / WIP: PR
Approve without a PR (continue now)   -> "no-pr"     -> Patchmill pushes the documents
```

## Planning review

### Entry 1: combined pass (spec and plan)

- **Scope:** this spec, together with
  `docs/plans/2026-12-04-issue-282-patchmill-should-at-least-optionally-create-draf-plan.md`.
- **Reviewer:** canonical `reviewer` agent, model
  `claude-bridge/claude-opus-5-5`, thinking `high`, base revision `2fedc52`.
- **Reviewed body SHA-256:** spec
  `ae5321195e8897728fd1413909c210d299f2aa928e89ac617cbb21e701477001`, plan
  `9e53b2f51d5e1886a3289d34063f85e8c3c6d6e8428ff945f303c281f2e02dc4`.
- **Survey:** verification (`pullRequestGaps`), Review wait (`isReviewWait`),
  `run-once` flow, merge detection (`derivePhase`), planning approval
  (`renderPlanningDialog`, `verifyPlanningApproval`), envelope facts,
  `HumanChannel`, host adapters, conflict search, and config. The reviewer
  confirmed that merge detection ignores `draft`, and that `ctx.ui.select` works
  in TUI and RPC modes.
- **Findings and dispositions:**
  - B1 (blocker), a Conflict resolution of a kept draft would mark it ready or
    move a done issue to Needs Info. Accepted: a third `draftHandoff` rule, the
    unattended handoff fact for it, and a skill wording change in Merge
    conflicts.
  - B2 (blocker), a shutdown during a pending readiness dialog can hang in RPC
    mode. Accepted: the controller aborts the dialog signal in `close()`.
  - S4, user-visible "ready" texts. Partly accepted: the planning gate comment
    gets a draft text. The end-of-run line, `MISSING_RESULT_WARNING`, and the
    "PR ready" label stay as a known wording gap (non-goal).
  - S5 (agent texts), S6 (site config page), S7 (Forgejo throws without a known
    prefix), S8 (glossary wording): accepted.
  - S1, S2, S3, S9: plan-only, see the plan record.
- **Inspection limits:** no Mermaid rendering, Pi dialog abort checked in the
  installed bundle only, no Forgejo server prefix settings.
- **Confirmation:** a fresh scoped pass on `bc61571` found no blockers. It
  suggested S-C1 (match the `planningRules` quote to the plan) and S-C5 (add the
  "PR ready" label to the wording gap). Both accepted as editorial fixes.
- **Final body SHA-256:**
  `e685787a6e6fecb6a454e60c5c5e1f5279621e222ee9f998201e6defcb171107`
- **Outcome:** `ready`
