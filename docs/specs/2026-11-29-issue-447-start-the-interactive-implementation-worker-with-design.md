# Start the interactive implementation worker with fresh context

Issue: [#447](https://github.com/rochecompaan/patchmill/issues/447)

## Problem

In an Interactive Issue run, the Console starts the implementation worker
through pi-subagents. `SubagentsClient.spawnWorker`
(`src/console/subagents-client.ts`) sends the `spawn` request with
`context: "fork"`. A fork copies the Console session into the worker session.
The worker therefore starts with the full planning conversation.

The issue and its comments give evidence from three runs:

| Run              | First worker turn | Worker input tokens     |
| ---------------- | ----------------- | ----------------------- |
| #440             | about 102k        | about 3.2M in 28 turns  |
| #438, first run  | about 171k        | about 13.8M in 40 turns |
| #438, second run | about 194k        | about 7.9M in 67 turns  |

In the first #438 run, the provider quota ran out and the run stopped after Task
3 of 5. Thus the fork costs tokens, and it can also stop the run.

The worker does not need the planning conversation. The pi-subagents fork prompt
itself tells the worker to use the inherited conversation only as reference. The
worker needs its envelope, the spec, and the plan.

## Decision

The Console starts the implementation worker with fresh context. The `spawn`
request sends `context: "fresh"`, not `context: "fork"`.

Send `"fresh"` explicitly. Do not omit the field. When the field is absent,
pi-subagents uses the agent's `defaultContext` or the user's
`defaultSubagentContext` setting, and either one can select a fork
(`resolveLaunchContractContext` in pi-subagents `src/api/preflight.js`).

### The envelope is sufficient

The task text does not change. `worker-launcher.ts` already passes
`launch.envelope` as the task. `renderRunEnvelope` (`src/kernel/envelope.ts`)
builds this envelope. It names the repository, worktree, branch, base, spec
path, plan path, pull request, stage, time limit, Command timeout limits, the
skill path, and the issue with its comments. An unattended implementation
session already starts fresh with the same kind of envelope and completes
issues. Thus no Console fact must move into the task text.

Approved planning changes reach the worker through the committed spec and plan,
not through the conversation. Interactive planning commits the documents, and
Patchmill pushes them before implementation starts.

### Resume continues the same worker

Guidance after a blocked worker and the Result reminder use `client.resume` with
the previous run ID. pi-subagents resumes from the child session file that the
run persisted (`async-resume.js`). That file exists for fresh and forked
children alike. Thus resume still continues the same worker conversation. The
worker keeps its own earlier turns, which is the context that resume needs.

### The supervisor channel does not depend on the fork

A worker can ask the Console for a decision through the native pi-subagents
supervisor channel. pi-subagents reports this channel as available for every
context mode (`diagnoseIntercomBridge` returns
`supervisorChannelAvailable: true`). Only the optional intercom bridge has a
`fork-only` mode. Patchmill does not configure that bridge. This change adds no
bridge configuration.

### The Console start message stays

`openIssueConsoleSession` (`src/console/console-session.ts`) appends the user
message `Start Issue run #N.` to the Console session. Its comment says that the
message exists so that a fork has a parent transcript. The message also records
the actual CLI or slash-command request of the maintainer. And it makes Pi write
the Console session file, because Pi writes a session file only after it has a
conversation message. Reopening and the choice of the newest session depend on
that file. Keep the message. Change the comment so that it gives the two reasons
that stay true: the message records the start request, and it makes Pi write the
session file.

The test "a fresh issue entering implementation can fork before any provider
response" (`src/console/console-session.test.ts`) proves that the pi-subagents
fork resolver can copy a Console session that has no assistant message.
Patchmill no longer forks the Console session, so remove this test. It tests
pi-subagents behavior that Patchmill does not use.

### The managed worker agent drops its fork sentence

Patchmill writes the managed agent definition `patchmill-implementation.md` from
`IMPLEMENTATION_TEMPLATE` (`src/cli/commands/init/agent-dir.ts`). It rewrites
the file when the text differs. The template says "The conversation before it is
context only." This sentence came with the fork. With fresh context, no
conversation comes before the envelope. Remove the sentence.

### Not changed

- Cost accounting and Retro sources still deduplicate entries that a fork copies
  (`src/kernel/issue-cost.ts`, `src/kernel/unfinished-runs.ts`,
  `src/kernel/retro-sources.ts`). Earlier runs have forked sessions, and other
  subagents can still fork. Keep this code.
- Interactive planning runs in the Console session itself, not in a worker. It
  is not affected.
- Unattended runs start Pi processes directly and do not use `SubagentsClient`.
  They are not affected.
- Historical plans that mention the fork, such as the #225 plan, stay as they
  are.

## Architecture assessment

This change does not change architecture. It changes one launch parameter of an
existing module interface. `SubagentsClient` still owns the pi-subagents RPC
protocol, and `createWorkerLauncher` still owns the worker lifetime. No module,
seam, adapter, or domain term changes. Domain modeling and codebase design
therefore do not apply. `GLOSSARY.md` has no term that names the fork, and no
ADR covers the worker context.

## Frontend design

Frontend design does not apply. The change has no browser-visible part.

## Verification

- `src/console/subagents-client.test.ts`: the spawn test asserts the exact
  `spawn` parameters, with `context: "fresh"`. This test is the contract between
  Patchmill and the pi-subagents RPC. It fails while the client sends `"fork"`.
- The existing worker-launcher tests continue to pass. They prove that the
  launcher passes the envelope as the task and resumes with the previous run ID.
- `npm test` and `npm run lint` pass.
- Evidence of the token reduction comes from the next Interactive Issue run. The
  Retro of that run can compare the first worker turn with the numbers above. No
  automated test measures tokens.
- The launcher tests use a fake pi-subagents bus. The resume behavior of
  pi-subagents is checked by reading its source. In the next Interactive Issue
  run, if a guidance resume or a Result reminder occurs, check that the resumed
  worker continues the same conversation.

## Visual explanation

The worker starts from the envelope and the committed documents, not from a copy
of the Console session.

```mermaid
flowchart LR
    subgraph Before
        C1[Console session<br/>planning conversation] -- "spawn context: fork<br/>copies 100k–200k tokens" --> W1[Implementation worker]
    end
    subgraph After
        E[Envelope] -- "spawn context: fresh" --> W2[Implementation worker]
        W2 -- reads --> D[Committed spec and plan]
    end
```

```diff
 client.request("spawn", {
   agent: WORKER_AGENT,
   task: input.task,
-  context: "fork",
+  context: "fresh",
   cwd: input.cwd,
   output: input.output,
   maxRuntimeMs: input.timeoutMs ?? MAX_SUBAGENT_TIMEOUT_MS,
 })
```

## Planning review

### Review 1: combined spec and plan

- Scope: combined pass of the spec and the plan (other document: the plan). No
  gate applies, so both documents cross the review boundary together at the
  start of implementation.
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `016031c320d75a497c148b3f5ccc0cccfac8d9a0`.
- Reviewed body SHA-256: the initial pass read the first draft, which was not
  hashed. The confirmation pass read the final bodies below.
- Specification body SHA-256 compared with the plan:
  `1d978695f6dbf6a108c78c91f9d72a0508bed1eec594cbc13adbc316d306d704`.
- Survey: the reviewer traced `createWorkerLauncher` to
  `SubagentsClient.spawnWorker`, the envelope from `renderRunEnvelope`, the
  pi-subagents context resolution, resume from the child session file, the
  supervisor channel, and the fork deduplication in `src/kernel`. All seven
  planner claims held. No architecture change.
- Findings:
  - S1, suggestion: the managed worker agent template still says "The
    conversation before it is context only." Accepted: the spec adds a section,
    and plan Task 1 removes the sentence and searches for it.
  - S2, suggestion: the new Console session comment must keep the persistence
    reason. Accepted: spec and plan Step 5 keep it.
  - S3, suggestion: resume is checked only against a fake. Accepted: the spec
    Verification and the plan Review Focus add a manual check in the next
    Interactive Issue run.
  - Minor: plan Step 5 asked to remove imports that do not exist. Accepted:
    removed. Minor: `npm test` needs installed dependencies. Accepted: plan Step
    7 runs `npm ci` first when `node_modules` is missing.
  - Minor: the spec diff does not show the Step 3 comment. Rejected: the
    reviewer itself noted it is not a contradiction; the diff shows only the
    behavior change.
- Inspection limits: no live pi-subagents spawn or resume; `npm test` and
  `npm run lint` were not run in the review because the worktree has no
  `node_modules`; visuals checked as source text.
- Confirmation: a fresh `reviewer` (same model and thinking) confirmed S1, S2,
  S3, and both minor corrections, with no remaining blockers.
- Final body SHA-256:
  `1d978695f6dbf6a108c78c91f9d72a0508bed1eec594cbc13adbc316d306d704`.
- Outcome: `ready`.
