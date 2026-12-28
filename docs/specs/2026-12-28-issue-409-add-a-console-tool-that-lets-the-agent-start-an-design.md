# Console tool that starts an issue's run

Issue: [#409](https://github.com/rochecompaan/patchmill/issues/409).

## Intent

In a Patchmill console, only the maintainer can start an issue's run, with
`/patchmill-issue N`. The Console agent often knows which issue comes next, for
example after the brainstorm workflow (#353) creates issues. With this change,
the agent can start the run after the maintainer agrees in the chat.

## Current state

- `src/console/extension.ts` registers `/patchmill-issue`. The handler checks
  the number, then the refusals (`controller.startRefusal() ?? startBlocked`).
  Then it calls `options.switchIssue`.
- `src/console/session-host.ts` supplies `switchIssue`. It opens the console
  session of the issue and switches to it. The new session starts the Issue run.
- The Web session extension uses the same `createPatchmillExtension`, but it
  supplies no `switchIssue`. The command does nothing there.
- A tool cannot switch sessions during its own turn. A session switch waits for
  the turn to end, and the turn waits for the tool.

## Goals

- The agent can start the Issue run of one issue by number.
- The result is the same as `/patchmill-issue N`.
- The agent learns at once why a start is refused.

## Non-goals

- No automatic start, and no confirmation dialog. The maintainer agrees in the
  chat, as the issue asks.
- No change to the web UI. A Web session does not get the tool.
- No change to `/patchmill-issue`, and no new way to open a console without an
  issue. #337 owns that.

## Approaches

1. **Record the request and run the command when the agent settles (selected).**
   The tool checks and records the number, and asks Pi to end the turn early.
   When Pi reports `agent_settled`, the extension sends `/patchmill-issue N` as
   a command. Pi documents this pattern in its `reload-runtime` example. The
   switch has one code path.
2. **Call `switchIssue` from the `agent_settled` handler.** This is shorter, but
   Pi warns that session control in an event handler can deadlock.
3. **Put the command in the editor for the maintainer.** This is safe, but the
   maintainer must still start the run. It does not meet the issue.

A throwaway test with the real Pi SDK and a fake model proved approach 1. A
single tool call used one model call. Then the session changed to issue 10, and
its run started.

## Design

### Tool

The tool is `patchmill_start_issue_run`. It takes `{ issue: number }`. It does
these steps in order:

1. If `issue` is not a positive safe integer, it returns
   `The issue number must be a positive integer.`
2. If a start is refused now, it returns the refusal text that
   `/patchmill-issue` shows. Examples are an active Issue run, pending
   stray-worker cleanup, and a worker that did not stop.
3. Otherwise it records the number and asks Pi to end the turn early
   (`terminate`). It returns:
   `Issue run #N starts when this turn ends. The console then switches to the session of issue #N. If the maintainer interrupts this turn, the run does not start.`

A refused or invalid call records nothing, and the agent's turn goes on. It does
not remove an earlier accepted request.

`terminate` is a hint. Pi ends the turn early only when each tool result of the
same batch has it. If the agent calls another tool in the same batch, or a
message is in the queue, the model continues. The recorded start stays until the
agent settles.

### Start after the turn

When the agent settles, the extension takes the recorded number and clears it.

- After a normal end, it sends `/patchmill-issue N` with
  `expandPromptTemplates: true`. Pi runs the command after all settled handlers
  finish. The model does not see the command text.
- After an abort, for example with Escape, it sends nothing.

The command does its own checks again. A refusal that appears between the tool
call and the switch shows in the chat, as it does for a typed command. A failed
switch also shows in the chat, as today.

If the agent calls the tool more than once in one turn, the last accepted number
wins. A console holds one session, so only one run can start.

### Agent guidance

The tool guidance says:

- Call the tool only after the maintainer agrees to start that specific issue.
- Never start a run because an issue exists or is ready.
- If the tool refuses, tell the maintainer the reason.

### Availability

The extension registers the tool only when it has `switchIssue`. This is true in
each terminal console session, also when the session starts without an issue. An
example today is a session that the maintainer opens with `/new`.

### Module

A new module, `src/console/start-issue-tool.ts`, owns the tool, the recorded
number, and the settled handler. Its interface is one function:

```ts
registerStartIssueTool(pi: ExtensionAPI, startRefusal: () => string | undefined): void
```

`extension.ts` keeps the refusal rule in one function and gives it to both the
command and the tool. The module needs no new seam or adapter. Tests use the
existing fake extension API and the real Pi SDK.

## Limits

- The switch leaves the current conversation. The issue's own console session
  opens, as with the command.
- If the maintainer sends a message in the seconds before the turn ends, the
  recorded start stays. Escape cancels it.
- As with the command, the switch does not take the Console session lock of the
  new issue. If a Web session or another console has that issue open, two
  processes can write its session. This fault exists today and needs its own
  issue.

## Documentation

`README.md` lists the tool, and the text about the next issue says that the
maintainer can also ask the agent.

## Verification

| Requirement                              | Verification                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| Starts the run in the issue's session    | Tests with the real Pi SDK and a fake model: a single call and a mixed batch |
| Same refusals, reported to the agent     | Extension tests: active run, pending and failed cleanup                      |
| Rejects invalid numbers                  | Extension test: `0`, `-1`, `1.5`, `2 ** 53`                                  |
| Available without a first issue          | Extension test with no `firstIssue`                                          |
| Not in a Web session                     | Existing extension test without `switchIssue`                                |
| No start after an abort, no second start | Extension test                                                               |
| Guidance needs the maintainer's consent  | Inspection. The repository does not test instruction text.                   |

## Visual explanation

```mermaid
sequenceDiagram
    participant M as Maintainer
    participant A as Console agent
    participant T as Start tool
    participant P as Pi
    participant C as /patchmill-issue
    M->>A: "Yes, start #10"
    A->>T: patchmill_start_issue_run(10)
    alt invalid or refused
        T-->>A: reason, the turn goes on
    else accepted
        T-->>A: recorded, with a hint to end the turn
        Note over A,P: a mixed batch or a queued message can continue the turn
        P->>T: agent_settled
        alt aborted
            T->>T: forget the number
        else normal end
            T->>P: send "/patchmill-issue 10"
            P->>C: run the command
            C->>C: check the refusals again
            C->>P: switch to issue 10 and start its run
        end
    end
```

## Skill decisions

- **Domain modeling:** the Console agent can now start an Issue run, so its
  glossary entry changes. There is no new term. The repository has no ADRs, and
  this choice does not need one.
- **Codebase design:** it applies to the one new module. See Module.
- **Frontend design:** it does not apply. There is no browser-visible change.

## Companion artifacts

- `GLOSSARY.md`: [Console agent](../../GLOSSARY.md)

## Planning review

- **Scope:** this document, together with the implementation plan.
- **Reviewer:** agent `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking
  level medium, from the configuration. Base revision `b1aa63f`.
- **Reviewed body SHA-256:** specification
  `624f6fb41144dd02bcbdc1c5f9c9a9098e01c1d206958be7ce16157414475cd0`, plan
  `fb2de659c132e16823c78c917a5eff853c9a1a1d8c0173173397c38d43a3edd9`.
- **Survey:** the new module hides validation, the pending number, and the
  delayed command behind one function. Pi runs the command after the agent
  settles, so the switch does not deadlock. Only the terminal console supplies
  `switchIssue`.
- **Findings:**
  - B1, `terminate` is only a hint: accepted. The specification describes mixed
    batches and queued messages. The plan has a test for a mixed batch.
  - S1, order of the test teardown: accepted. The plan gives the order.
  - S2, the switch does not take the Console session lock: accepted. The
    specification names this existing limit.
- **Confirmation:** B1, S1, and S2 resolved. No new blocker.
- **Inspection limits:** read-only. The reviewer did not run the planned tests
  or repeat the throwaway test.
- **Final body SHA-256:** specification
  `4241e32fcd7a4fdc3b4486bacd57d8ec38b8ef6454b2076adf4d564301c8935a`, plan
  `b82e4e6c3c92ef746b6382e99983f586cfdded47bf7605121a0ec3cbfe604d12`.
- **Outcome:** `ready`.
