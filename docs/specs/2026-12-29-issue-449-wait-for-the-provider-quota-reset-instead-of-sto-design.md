# Wait for the provider quota reset

Issue: [#449](https://github.com/rochecompaan/patchmill/issues/449). Base
revision: `12b112c`.

## Intent

When the model provider reports a usage limit and gives a near reset time, an
Issue run waits and then continues the same session. The maintainer does not
have to start the run again.

## Current behavior

- `src/kernel/provider-failure.ts` knows sign-in failures and other failures. A
  usage limit is an "other" failure.
- The phase result does not parse, so `runOneIssue` stops at Needs Info. The
  work stays in the worktree.
- In the run of #438, the provider sent this text:

```text
Claude quota exceeded — rate limit (five_hour) — resets 1:20:00 PM: You've hit your 5-hour limit · resets 1:20pm (Africa/Johannesburg)
```

## Goals

- Patchmill recognizes a usage limit and reads its reset time.
- An unattended run waits for the reset, then continues the same Pi session.
- An Interactive Issue run waits by default. The maintainer can try at once or
  stop.
- If a wait cannot help, the run stops at Needs Info, as today.

## Non-goals

- Usage limits in the interactive planning chat, triage, Issue ranking, or Retro
  sessions. In the chat, the maintainer can send the message again.
- Usage limits that stop only a subagent of a session.
- The workflow engine in `src/workflow`, which `run-once` does not use yet.
- Retries of host outages (#238).
- A configuration key for the wait.

## Approaches

1. **Wait inside the phase launch (selected).** A new module starts the phase
   session, waits, and continues it. The run loop sees one session. Thus the
   session limit, the usage totals, and the session records need no change.
2. **Wait in the run loop.** Each continuation is then a new session with a new
   directory. The loop needs exceptions for the session limit and for usage that
   both directories contain.
3. **End the attempt and let the Runner start it later.** This frees the Runner,
   but it needs a stored wait and a new selection rule. It also loses the
   session, and it does not help `patchmill run-once`.

## Design

### Classification and reset time

A Provider failure gets a `kind`: `signIn`, `quota`, or `other`. The `kind`
replaces the `signIn` flag. A text about a quota, a rate limit, a usage limit,
too many requests, or status 429 is `quota`. If a text matches both `quota` and
`signIn`, it is `quota`.

`quotaReset(message, now)` in `src/kernel/quota-reset.ts` returns the reset time
or nothing. It uses the first form that matches:

| Form                                       | Meaning                      |
| ------------------------------------------ | ---------------------------- |
| `resets 1:20pm (Africa/Johannesburg)`      | Clock time in the given zone |
| `resets 1:20:00 PM`                        | Clock time in the local zone |
| `Try again in ~123 min.` (ChatGPT account) | Minutes from now             |

A clock time means its next occurrence, with its seconds. A time at most 5
minutes in the past means that the reset has occurred. Changes to and from
summer time count: a clock time that occurs twice means the later one, and a
clock time that a day skips means the next day.

If a text names a weekly, seven-day, or monthly limit, the function returns
nothing, because the text can omit the date. An unknown zone also gives nothing.

### When a run waits

Patchmill waits when all these conditions are true:

- The phase session ended without a valid result. It was not aborted, did not
  reach the Session cap, and did not reach the Stall limit.
- The last assistant message is a `quota` Provider failure.
- The reset time is known, and is at most 6 hours away. The margin is not part
  of the 6 hours.
- The phase is not interactive planning.

The wait ends 1 minute after the reset time. It follows the wall clock, so a
computer that sleeps does not make the wait longer.

### Continuation

- **Unattended:** Patchmill starts Pi again on the same session file, in the
  same session directory, with a short prompt to continue.
- **Interactive:** Patchmill resumes the same worker with the same prompt.
- The logs of the continuation follow the earlier logs.
- The continuation gets a new Session cap and a new Stall count, as a Guidance
  wait does for the cap. The recorded Stalls of all parts are added together.

After a continuation, Patchmill examines the session again. A **new reply** is
an assistant message after the wait that did not fail and was not aborted.

| State                                         | Action                                   |
| --------------------------------------------- | ---------------------------------------- |
| Valid result, or a different failure          | Handle it as today                       |
| Usage limit, and a new reply                  | Wait again                               |
| Usage limit, no new reply, after a full wait  | Stop at Needs Info                       |
| Usage limit, no new reply, after `Try now`    | Wait again                               |
| The launch failed, or recorded no new message | Print the reason, and stop at Needs Info |

In the last case, the run keeps the usage limit as its public reason, also when
the continued session wrote other messages before it failed. The local output
gives the error of the launch. If there is none, it names the log file.

### Interactive dialog

Patchmill runs the dialog and the timer itself, because the Console agent can
use the same quota. The dialog opens at once:

- Title:
  `The model provider's usage limit is reached. The worker continues at 13:21.`
- Options: `Try now`, `Stop at Needs Info`.

If nobody answers, the dialog closes at the end of the wait and the worker
continues. In the browser, the console also sends the existing "question closed"
status, because Pi does not tell the browser about a dialog that a timer closes.

If the maintainer presses Escape, the dialog closes and the wait goes on.
Without a dialog UI, the run waits. The open dialog is a Run wait of kind
`dialog` with the reason `Usage limit: continues at 13:21`, so the board shows
it.

### Unattended wait

The wait is part of the current Run attempt. The issue stays In Progress, and
the attempt keeps its lock and worktree. `patchmill run` starts no other issue
during the wait. The first stop signal ends the wait and pauses the run, as it
does for an active session.

### Texts

The CLI output and `history.jsonl` get these lines:

- `The model provider's usage limit is reached. Patchmill waits until 13:21 and then continues the same session.`
- `Patchmill continues the session.`
- `The usage limit is reached again without progress. Patchmill does not wait again.`
- `The session could not continue: <reason>`

A stop at Needs Info has this public reason. It does not contain the provider's
message:

- `The model request failed: the provider's usage limit is reached. Run patchmill run-once --issue 449 after the limit resets.`

All times are local `HH:MM` and include the 1-minute margin.

## Architecture

- `quota-wait.ts` is a deep module. Its one function,
  `launchWithQuotaWaits(input)`, replaces the call of `launchPhase` in
  `run-once.ts`. It hides the wait conditions, the timer, the continuation
  prompt, and the progress check. Its result is a normal `PhaseRun`.
- `quota-reset.ts` has pure functions: `quotaReset` and `clockText`, which gives
  the local `HH:MM`.
- `HumanChannel.awaitQuotaReset({ until, signal })` is the only new operation at
  an existing seam. `ConsoleController` and the test channel implement it. The
  kernel owns the timer and aborts `signal` at the end of the wait. The method
  returns `continue`, `stop`, or `quit`. It returns `continue` when `signal`
  aborts, and `quit` when the console closes.
- `PhaseLaunch` gets `sessionFile` and `appendLogs`. The Pi launcher already has
  both options for its Stall restart. The worker launcher uses only
  `appendLogs`.
- `PhaseRun` gets `providerFailure`. The new module sets it when a continuation
  fails, and `explainProviderFailure` then uses it instead of the session file.
- `now` and `sleep` enter through `RunOnceDeps`, so tests do not wait.

Tests use the module interfaces: `quotaReset`, `launchWithQuotaWaits` with fake
launchers, the controller, and `runOneIssue` with the fake Pi.

## Domain

This is a single-context change, and the repository has no ADRs. `GLOSSARY.md`
gets the term **Quota wait**, and **Provider failure** names its three kinds. A
Quota wait is not a Budget wait: a Budget wait uses Patchmill's own limits and
occurs before a run starts.

## Frontend

Frontend design does not apply. The dialog uses the existing select dialog, and
no layout or style changes.

## Accepted limits

- `patchmill run` can be idle for up to 6 hours and 1 minute in one wait, also
  when another issue could use a different provider.
- If the computer or Patchmill stops during the wait, the next attempt starts a
  new session. The work in the worktree stays.
- After Escape, the dialog does not return. To stop then, close the console,
  which pauses the run.

## Acceptance criteria

1. The text of #438 gives 13:20 in `Africa/Johannesburg` on a computer in any
   zone. Automated test.
2. An unattended run that reaches a limit waits, continues the same session
   file, and completes as one session. Automated test.
3. Without a reset time, with a reset more than 6 hours away, or without
   progress after a wait, the run stops at Needs Info with the new reason.
   Automated tests.
4. An interactive run continues the same worker after the wait, or after
   `Try now`. `Stop at Needs Info` stops it. Automated tests.
5. A stop signal or a console shutdown during the wait pauses the run. Automated
   tests.

## Companion artifacts

- `docs/specs/2026-12-29-issue-449-wait-for-the-provider-quota-reset-instead-of-sto-design-page.html`:
  [Design page](2026-12-29-issue-449-wait-for-the-provider-quota-reset-instead-of-sto-design-page.html)
- `GLOSSARY.md`: [Quota wait and Provider failure](../../GLOSSARY.md)

## Planning review

### 2026-12-29, combined pass

- Scope: this document and the plan. Base revision: `12b112c`.
- Reviewer: `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking medium, fresh context.
- Reviewed body SHA-256 at the confirmation: spec
  `63be21e83de3992e6d75b414fe2ab9f03ca8a8502d76c41810db90c564cb4318`, plan
  `9bd5163914216b5223c5389fef8b0fbc113340ec7cc765107a4ff2e379123232`. The hashes
  of the first pass were not recorded.
- Survey: the wait belongs at the phase launch. The Pi launcher and pi-subagents
  can continue a failed session.
- First pass, all accepted: B1 browser dialog stays open (question-closed
  status). B2 reset arithmetic (real zone offsets, tested code). B3 a missed
  `signIn` assertion. B4 fixtures lose session evidence (full error, appending
  fake Pi, failed worker test). B5 failed continuation (both cases defined). B6
  page rules (time forms and exclusions added). S1 to S3 task order, new reply,
  and timing tests.
- Confirmation: B1 to B4 and S1 to S3 are resolved. Three blockers remained: B5
  the public reason came from the changed session file, B6 "6 hours" without the
  margin, and B7 strict type errors in a test snippet.
- After the confirmation, all three were accepted and corrected. No reviewer has
  examined these corrections.
- Limits: no live provider, browser, or worker.
- Final body SHA-256, after these corrections:
  `e4ce9a4bf0e531944a097dd9ea4e40116a09f678594ee8cc2d5c62ac5ab625b5`. Outcome:
  `blocked`.

### 2026-12-29, second combined pass

- Requested by the maintainer. Scope: this document and the plan. Base revision:
  `12b112c`.
- Reviewer: `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking medium, fresh context.
- Reviewed body SHA-256, first pass: spec
  `e4ce9a4bf0e531944a097dd9ea4e40116a09f678594ee8cc2d5c62ac5ab625b5`, plan
  `3ddcb75bb3bcab28967342f2decf1bb55585a19148426b6276f2ee5ae2689b26`.
- Reviewed body SHA-256, confirmation: spec
  `e4ce9a4bf0e531944a097dd9ea4e40116a09f678594ee8cc2d5c62ac5ab625b5`, plan
  `e1d805e5c423ea3ae852beeaac0ee9bc862ec761e72906871172d3de44ed9675`.
- Survey: the phase launch is the correct place for the wait, and the module and
  its seams are justified. No ADR or glossary conflict.
- B5, B6, and B7 of the earlier pass are resolved.
- C1, blocker, accepted: the design page did not say that a usage limit wins
  over a refused sign-in. The page has a new rule, and a qualified sign-in line.
- C2, suggestion, accepted: the plan also recognizes `7_day`, with a test.
- C3, suggestion, accepted: the plan tests the wait without a dialog.
- Confirmation: C1, C2, and C3 are resolved. No new blocker.
- Limits: no live provider, browser, or worker. The planned code and tests were
  not run as a whole.
- Final body SHA-256:
  `e4ce9a4bf0e531944a097dd9ea4e40116a09f678594ee8cc2d5c62ac5ab625b5`. Outcome:
  `ready`.
