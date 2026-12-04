# Add the control-plane store, issue copy, and workflow backend to `patchmill serve`

Issue: [#358](https://github.com/rochecompaan/patchmill/issues/358), part of
[#356](https://github.com/rochecompaan/patchmill/issues/356).

Parent spec:
[Patchmill control-plane prototype design](2026-11-14-issue-356-patchmill-control-plane-prototype-design.md)
(`docs/specs/2026-11-14-issue-356-patchmill-control-plane-prototype-design.md`
on `origin/main`). The parent spec is the approved design. This document does
not change it. It names the parent sections that this slice delivers, and it
records the decisions that the parent spec leaves open.

## Parent sections delivered

The parent's Delivery table gives #358 "store, issue copy, issue and status
routes, backend, board data", after #357. This slice delivers these parent
sections, within that limit:

- **Decision** and **Configuration:** the `"control-plane"` value of
  `workflow.stateTracking`, `controlPlane.url`, `PATCHMILL_CONTROL_PLANE_URL`,
  and the `serve` options `--api-host`, `--api-port`, `--db`, and
  `--poll-interval`.
- **Transport and access:** the control-plane API listener, the bearer token
  from `PATCHMILL_CONTROL_PLANE_TOKEN` or the token file, `/health`, and request
  limits.
- **Repository identity:** the repository key and its check on every request.
- **Issue copy:** polls, `sync(n)`, open pull requests, and a kept copy after a
  failed download.
- **Control-plane storage:** `node:sqlite`, migrations, the issue copy tables,
  `status_changes`, the triage due flag, **Issue revision**, and
  **Transactions**.
- **Control-plane protocol:** the **Issues**, **Status**, and **Health and
  errors** routes.
- **Workflow state backend:** `ControlPlaneWorkflowState`.
- **Run connection, Run data for the web page:** the board part only. The
  control-plane `RunDataSource` shows issues, pull requests, and status from the
  store.
- **Commands in control-plane mode:** `serve`, `status`, and `doctor`, and the
  refusals of `release`, plain `run-once`, and `labels setup`.
- **Observability:** structured log lines of the control plane.

These parts of the parent spec are **not** in this slice: assignments, issue
selection, `--max-assignments-per-runner`, and the ownership check of a status
write (#360); the triage lock and its lease (#359); the runner's triage lane
(#361); terminal interactive runs (#362); run connections, run events, and live
run data (#363); the `control-plane` commands (#360); and
`npm run smoke:control-plane`, which needs runners (#360).

## Analysis

**Domain modeling.** This slice makes the parent's terms real in code. The
parent's Terminology section defines **Control plane** and **Status change**,
and its Issue copy and Issue revision sections use **Issue copy** and **Issue
revision** as terms. `GLOSSARY.md` gets these four terms in this slice. See
Companion artifacts. `GLOSSARY.md` already defines **Runner** for the local
`patchmill run` from #398. This slice adds no runner code, so that entry does
not change. The parent's other new terms (Runner capacity, Triage lock, Issue
selection, Assignment, Run connection, Run event) go into `GLOSSARY.md` with the
slices that add them.

**Codebase design.** This slice adds modules with interfaces and one new seam in
the web run data. See Modules. The vocabulary of
`.patchmill/skills/codebase-design/SKILL.md` applies.

**Frontend design.** It does not apply. The web page does not change. In
control-plane mode the snapshot says `sessions: false`, and the page already
shows the view-only composer for that value (`web/issue.js`, `renderComposer`).
The `--sample` board uses the same path today.

## Decisions this slice records

The maintainer answered points 1 to 4 in the planning chat. The other points are
planner decisions that a builder needs and that the parent spec leaves open.

1. **No Web sessions in control-plane mode.** In control-plane mode, `serve`
   does not create a Session hub. The snapshot says `sessions: false`, so the
   web page cannot start a Web session. Presence still works. Reason: the parent
   spec says that the control plane never starts processes and only reads its
   checkout. A Web session would work on an issue that no runner owns. #305 adds
   web-started runs that a runner hosts. Label mode and local state mode keep
   the Session hub and Web sessions unchanged.
2. **No run files in the control-plane board.** The control-plane
   `RunDataSource` reads no `.patchmill/runs/` files. Serve's checkout can be a
   runner's checkout, so its run files would show the runs of one runner only.
   The issue page shows the issue, its status, its pull requests, and its
   documents from git, with an empty Issue thread. #363 fills the thread from
   run events.
3. **Commands of later slices refuse.** In control-plane mode, `triage` (#359),
   `run-once --interactive` (#362), and `run` (#360) refuse with a message that
   names the slice. This follows #398, which already decided the `run` text. The
   issue asks for the refusals of `release`, plain `run-once`, and
   `labels setup`. So in this slice no command creates a
   `ControlPlaneWorkflowState`. Its tests use a fake client. #359 and #360 add
   its first production callers.
4. **`status --all` reads closed issues.** `GET /v1/issues` accepts `state=all`.
   The default is `state=open`, as the parent spec gives.
5. **Pull requests have a table.** The parent's table list omits them, but its
   Issue copy section downloads them on every poll. A `pull_requests` table
   holds the open pull requests of the last successful poll.
6. **Unreadable dependency links are recorded.** Each issue row records whether
   its dependency links were read and when. A failed read of one issue's links
   marks that issue `unreadable` and does not fail the poll. #360 treats
   `unreadable` as blocked, as the parent's selection rule says. An issue whose
   links were never read has the state `unknown`, for example after a status
   write to `ready` between two polls. For #360: treat `unknown` like
   `unreadable`.
7. **No ownership check yet.** `POST /v1/status/{n}` accepts and validates
   `runner`, but it checks no ownership. Assignments do not exist before #360.
   #360 adds the check and the `assignments` table.
8. **GET requests carry the repository key as a query parameter,**
   `?repository=<key>`. POST requests carry it in the JSON body, as the parent
   spec shows.
9. **Duration and limits.** `--poll-interval` accepts a positive integer with
   `s`, `m`, or `h`, for example `30s`, `3m`, or `1h`. The minimum is `10s` and
   the maximum is `24h`. The request body limit is 1 MiB. A client request times
   out after 60 s. Event batch limits come with events in #363.
10. **The due flag.** The `triage_lock` table has one row with the due flag
    only. #359 adds the lock columns with a migration. `serve` sets the flag
    when it starts, not the store when it opens. A poll sets it when it stores a
    new or changed issue or comment. `sync(n)` does not set it, because triage
    and runs call `sync(n)` themselves.
11. **Database errors give 503.** An error from `node:sqlite` during a request
    gives 503 with code `unavailable`. These are errors with the code
    `ERR_SQLITE_ERROR`, and `ERR_INVALID_STATE` from a closed database. Any
    other unexpected error gives 500.
12. **Private files.** `serve` creates the state directory
    `~/.local/state/patchmill/` with mode `0700` when it is missing, and the
    database file with mode `0600`. The issue copy can hold private issues.
13. **Documentation waits for #360.** README does not document control-plane
    mode in this slice, because no command can run work in it yet. #360 adds the
    documentation when the mode is usable.
14. **A lazy client in the mode object.** The mode object's
    `createWorkflowState` is synchronous, but the repository key and the token
    are read asynchronously. So the control-plane mode creates a client that
    reads them on its first call. `WorkflowStateInput` gets two optional fields,
    `runner` and `env`. Existing callers do not change.

## Configuration

`workflow.stateTracking` accepts `"labels"`, `"local"`, or `"control-plane"`.

`controlPlane.url` is a new optional key. It must be an `http:` or `https:` URL
without user information, query, or fragment. Config parsing rejects it when
`workflow.stateTracking` is not `"control-plane"`. The URL that clients use is,
in order: `PATCHMILL_CONTROL_PLANE_URL`, then `controlPlane.url`, then
`http://127.0.0.1:4281`. The environment variable has the same URL rule. Other
modes ignore the environment variable.

## Modules

Seven modules carry this slice. The first six are new files in
`src/control-plane/`.

### Repository key

`repositoryKey({ provider, host, owner, repo })` returns
`<provider>:<host>/<owner>/<repo>` with host, owner, and repo in lowercase.
`readRepositoryKey({ config, host, runner, repoRoot })` reads the host name of
the `origin` remote and `Host.repository()`. A new function `originHost` in
`src/host/origin.ts` reads the host name. It uses the same URL forms as
`originRepository`.

### Control-plane store

`ControlPlaneStore` owns the SQLite database and every transaction. HTTP
handlers, the issue download, and the run data call it. No other module runs
SQL.

- **Opening.** `ControlPlaneStore.open({ path, repository, now })` creates the
  parent directory (mode `0700`) and the file (mode `0600`), opens the file with
  `DatabaseSync` from `node:sqlite`, and enables WAL mode, a 5 s busy timeout,
  and `synchronous = FULL`. It applies known forward migrations in one
  transaction. It throws when the schema version is newer than the code knows,
  or when the stored repository key differs from `repository`.
- **Writes** use `BEGIN IMMEDIATE`. No transaction waits on the network. The
  download calls the host first and passes the results to the store.
- **Tables** in migration 1:
  - `schema_version` and `meta`, which holds the repository key and the download
    cursor (`fullSyncAt`, `syncedUpTo`);
  - `issues`: number, title, body, labels (JSON), state, URL, author, created
    time, downloaded time, the dependency read state (`unknown`, `read`, or
    `unreadable`), and the time of the last dependency read;
  - `comments`: URL (key), issue, author, body, created time. A comment without
    a URL is not stored, because it cannot be compared or matched to a question;
  - `dependencies`: issue, repository, number, and state;
  - `pull_requests`: number and the `PullRequest` JSON;
  - `status_changes`: autoincrement ID, issue, write ID, time, status, run ID,
    summary, cost, warnings (JSON), question URL, and runner. Rows are only ever
    inserted. The table has no foreign key to `issues`, so removing a damaged
    issue row never removes status history.
  - `triage_lock`: one row, with the due flag.
- **Damaged rows.** A row whose JSON column fails to parse, or whose values fail
  `isIssue` from `src/state/records.ts`, is damaged. Reads skip it and report
  its number. The next poll is then a full download. A full download removes
  each damaged row that the repository did not return, as local state mode does.
- **Revision.** An issue's revision is the decimal ID of its latest status
  change, or `"0"` when it has none.
- **Status writes.** `appendStatus` takes `ifRevision`, `writeId`, an optional
  runner, and the change. In one transaction it reads the latest change. If that
  change has the same write ID, it returns `repeated` with that revision. If the
  current revision differs from `ifRevision`, it returns `stale` and writes
  nothing. Otherwise it inserts the row with the store's time and returns
  `recorded` with the new revision. An issue that is not in the copy is not
  found.

### Issue download

`createIssueDownload({ host, store, now, log })` returns `poll()` and
`syncIssue(n)`. Only one download runs at a time. A second call waits for the
first.

- **A poll** uses the rules of `src/state/sync.ts`. It does a full download when
  there is no cursor or a damaged row, and otherwise an incremental download
  from `syncedUpTo` minus `SYNC_OVERLAP_MS`. It lists issues, comments, and open
  pull requests. If any of these fails, the poll fails, the store keeps the last
  good copy, and the poll is logged as failed. Then it reads the dependency
  links of every open issue whose status is `ready`. One failed read marks that
  issue `unreadable`. The store applies the download in two transactions: first
  issues, comments, and pull requests, then the dependency states. Each waits on
  no network call. The first sets the due flag only when an issue or comment is
  new or different.
- **`syncIssue(n)`** calls `viewIssue(n)` and, for an open issue,
  `listIssueDependencies(n)`. It stores both and returns the stored issue. A
  failed `viewIssue` throws a download error, which the API answers with 502.
- **`startPolling({ download, intervalMs, clock, log })`** polls once at once,
  and then once per interval after each poll ends. `stop()` waits for a running
  poll.

### Token

`resolveControlPlaneToken({ env, create, path })` returns
`PATCHMILL_CONTROL_PLANE_TOKEN` when it is set and not blank. Otherwise it reads
the token file. The default path is
`~/.local/state/patchmill/control-plane.token`. With `create: true`, which only
`serve` uses, a missing file is created with mode `0600`, in a directory that is
created with mode `0700` when it is missing, and 32 random bytes in hex. Clients
use `create: false`, and a missing token is an error that says to set the
variable or start `patchmill serve`.

### Control-plane API

`startControlPlaneApi({ host, port, token, store, download, log })` starts a
`node:http` listener and returns its URL, whether it is exposed to the network,
and `close()`. It validates input, checks the token and the repository key, and
calls the store or the download. All responses are JSON.

| Route                      | Result                                                               |
| -------------------------- | -------------------------------------------------------------------- |
| `GET /health`              | 200 `{ "ok": true }` after a successful query, or 503. No token.     |
| `GET /v1/issues`           | `{ issues, syncedAt }`. `state=open` (default) or `state=all`.       |
| `GET /v1/issues/{n}`       | One issue, open or closed.                                           |
| `POST /v1/issues/{n}/sync` | Downloads issue `n` now and returns it. 502 when the download fails. |
| `GET /v1/status/{n}`       | `{ changes }`: the full status history, oldest first.                |
| `POST /v1/status/{n}`      | `{ revision }`, or 409 `revision-conflict`. See Status write.        |

An issue in a response has the `Issue` fields, `status` (`"untriaged"` when it
has no change), `statusSince`, `revision`, and `questionUrls`: every question
URL recorded for it.

- **Token.** Every route except `/health` needs `Authorization: Bearer <token>`,
  from loopback too. The comparison uses `timingSafeEqual` on SHA-256 digests. A
  missing or wrong token gives 401 with code `unauthorized` and no detail.
- **Repository key.** A missing key is 400. A key that differs from the store's
  key is 409 `repository-conflict`.
- **Status write.** `ifRevision` and `writeId` are required, non-blank strings
  of at most 200 characters. `change.status` must be a workflow status. The
  optional fields are strings, and `warnings` is a string array. `runner` is
  optional and non-blank when present.
- **Errors** have the shape `{ "error": { "code", "message" } }` and never a
  stack trace. The codes and statuses are `invalid-input` 400, `unauthorized`
  401, `not-found` 404, `repository-conflict` and `revision-conflict` 409,
  `too-large` 413, `internal` 500, `download-failed` 502, and `unavailable` 503.
  An unknown route or method is 404.
- **Limits.** A body over 1 MiB is 413. A `Content-Length` over the limit is
  refused before the body is read.

### Client

`createControlPlaneClient({ url, token, repository, fetch })` hides HTTP and
returns typed results. It uses the global `fetch`. Each request takes an
optional `signal` and times out after 60 s, which is longer than one poll,
because a sync waits behind a running poll. A timeout or an abort is a
`transport` error. Errors are `ControlPlaneError` with a `kind`: `transport` (no
response), `unavailable` (503), `conflict` (409), `not-found`, `invalid` (400
and 413), `unauthorized`, `download-failed`, or `internal`.
`connectControlPlane({ config, env, host, runner, repoRoot })` returns a client
that resolves the URL, token, and repository key on its first call and keeps
them.

### `ControlPlaneWorkflowState`

`src/kernel/control-plane-workflow.ts` implements `WorkflowState` with a
`ControlPlaneClient` and the runner's `Host`. It uses the `Host` only for
`commentIssue`. It writes no files.

- `openIssues()` and `issue(n)` read from the client and remember each issue's
  revision. `fromPatchmill` is true for a comment whose URL is in
  `questionUrls`.
- `setStatus(n, update)` reads issue `n` first when it has no revision for it.
  It creates one write ID for the call. With `postQuestionThenRecord`, it posts
  the question through the `Host` and then sends the status with the remembered
  revision as `ifRevision`. On success it remembers the new revision. A conflict
  rejects with "Status update failed: issue #N changed since Patchmill read it."
  It resolves to `[]`.
- `sync(n)` calls the sync route and remembers the revision. `sync()` does
  nothing.
- **Outages.** The constructor takes `outages`. With `{ kind: "fail" }`, for
  triage, every error rejects at once. With
  `{ kind: "wait", signal, sleep, random }`, for a Run attempt, a `transport` or
  `unavailable` error is retried with capped backoff (1 s doubling to 30 s, with
  jitter) until the call succeeds or `signal` aborts. Each request also gets
  `signal`, so an abort cancels a request in flight. Other errors are not
  retried. In `setStatus`, the retry wraps only the status request inside the
  `record` step of `postQuestionThenRecord`, so an outage never posts the
  question twice. A retried status write reuses its write ID.
- Each instance has its own remembered revisions.

### State-tracking mode

`src/kernel/state-tracking-mode.ts` gets the control-plane mode object and new
answers that commands ask instead of comparing strings:

| Answer                | Labels               | Local state              | Control plane                     |
| --------------------- | -------------------- | ------------------------ | --------------------------------- |
| `createWorkflowState` | `LabelWorkflowState` | `LocalWorkflowState`     | `ControlPlaneWorkflowState`, fail |
| `statusTitles`        | `config.labels`      | `WORKFLOW_STATUS_TITLES` | `WORKFLOW_STATUS_TITLES`          |
| `labelsSetup`         | allowed              | refused (today's text)   | refused                           |
| `doctorWorkflowCheck` | `labels`             | `state`                  | `control-plane`                   |
| `ignoredStatePaths`   | none                 | `.patchmill/state/`      | none                              |
| `run`                 | allowed              | allowed                  | refused (#398's text)             |
| `release`             | allowed              | allowed                  | refused                           |
| `runOnce`             | allowed              | allowed                  | refused                           |
| `interactiveRunOnce`  | allowed              | allowed                  | refused                           |
| `triage`              | allowed              | allowed                  | refused                           |
| `status`              | refused (new text)   | `local`                  | `control-plane`                   |
| `serve`               | `file`               | `file`                   | `control-plane`                   |

The refusal texts are:

- labels setup: "Control-plane mode does not use labels."
- run: "patchmill run does not support control-plane mode yet (#360)."
- release: "patchmill release does not work in control-plane mode. Use patchmill
  control-plane abandon (#360)."
- plain run-once: "patchmill run-once without --interactive does not work in
  control-plane mode. Use patchmill run (#360)."
- interactive run-once: "patchmill run-once --interactive does not support
  control-plane mode yet (#362)."
- triage: "patchmill triage does not support control-plane mode yet (#359)."
- status in labels mode: 'patchmill status requires workflow.stateTracking
  "local" or "control-plane".' The maintainer approved this change in the
  planning chat. It changes one assertion of an existing labels-mode test
  (`src/cli/commands/status/main.test.ts`), and that is the only edit to label
  or local state mode tests.

Each command checks its answer after it loads the config and before it takes a
lock, creates a host, or writes. The comparison in `src/kernel/triage.ts`
(`commentKind`) stays, because triage refuses in this mode until #359.

### Control-plane run data

`createFileRunDataSource` in `src/web/file-run-data.ts` gets one seam, a **board
state** input. It answers what differs between the two sources:

- `read()`: open issues, open pull requests, and the time of the last download;
- `roles(issue)`: the workflow status of an issue, as a list of roles;
- `fingerprint(issue)`: a string that changes when the issue's state changes;
- `readsRunFiles`: whether the source reads `.patchmill/runs/`;
- `checkRepository()`: the repository check before each read.

The file adapter keeps today's behaviour: the host board cache,
`readWorkflowRoles`, `issueFingerprint`, run files, and the local cursor check.
The control-plane adapter, `createControlPlaneBoardState({ store })`, reads the
store. Its fingerprint hashes the stored issue, its revision, and the open pull
requests. With `readsRunFiles: false`, the observation is the empty observation,
and the issue detail reads no run records and no run history. Document links and
Issue documents come from git, as today.

This seam has two real adapters, so it is not speculative. It keeps the
projection, document, and feed logic in one module, so both sources show the
same board. The issue feed already polls each subscribed issue's fingerprint, so
a poll, a sync, or a status change reaches an open issue page within one feed
tick. The board reloads its snapshot and compares the revision, as today.

### Commands

**`serve`.** `parseServeArgs` accepts `--api-host`, `--api-port`, `--db`, and
`--poll-interval`. After it loads the config, `serve` asks the mode's `serve`
answer:

- `file`: today's behaviour. The control-plane options are refused with 'Use
  --api-host, --api-port, --db, and --poll-interval only with
  workflow.stateTracking "control-plane".'
- `control-plane`: `--sample` is refused with "--sample does not work in
  control-plane mode." `serve` then reads the repository and its key, resolves
  the token (and creates the file when needed), opens the store, sets the due
  flag, starts the API listener, starts the web listener with the control-plane
  run data, presence, and no Session hub, and starts polling. It refuses to
  start when it cannot read the repository, open the database, or bind either
  address. On stop it stops polling and closes both listeners and the store.
- With `--sample`, `serve` reads the config only when the config file exists, so
  `--sample` keeps working without a repository.

Defaults: API `127.0.0.1:4281`, database
`~/.local/state/patchmill/control-plane.db`, poll interval `3m`. A non-loopback
API address prints "Warning: the control-plane API is available on the network.
HTTP does not encrypt content. Use only a trusted network or VPN." `serve`
prints both URLs. The board URL keeps its web token. The API URL carries no
token.

**`status`.** In control-plane mode it reads issues with `state=open` or
`state=all`, prints "Synced up to …" from `syncedAt`, and prints one row per
issue that has a status. `--issue N` reads the issue and its status history. An
unknown issue prints "Issue #N is not in the control plane's issue copy."
Blockers stay live reads through the `Host`, as today. `readBlockers` takes a
function that returns the repository name, and a status lookup, instead of a
`StateStore`, so both modes share it. It calls the function only when there are
candidates and keeps today's warning when the call fails, so local state mode
behaves as today.

**`doctor`.** The `control-plane` check calls `GET /health` and then
`GET /v1/issues` with the token. It reports the URL on success. It fails with
the reason on a transport error, a 503, a refused token, or a repository
conflict. The labels check and the state check are skipped.

## Observability

`src/control-plane/log.ts` writes one JSON object per line to standard error,
with `time`, `level`, `op`, and the fields that apply: `issue`, `runner`,
`revision`, `status`, `result`, `code`, and `error`. The `op` values are
`start`, `poll`, `sync`, `status`, `due`, and `request`. Logs keep validation
errors, conflicts, database errors, download errors, and transport errors apart
with `code`. They never contain tokens, request headers, or bodies.

`serve` logs its start with the schema version, database path, repository key,
and API address. It logs each poll's result and the number of changed issues,
each due flag change, each status change after commit, and each failed request.

## Testing

The changes touch persistence, an HTTP contract, a security boundary, and error
handling, so the tests pass the Testing Value Gate. Tests use temporary
directories, temporary SQLite files, fake hosts, an injected clock, and a fake
client. They make no network calls except to the loopback listener under test.

The issue's acceptance maps to tests as follows:

- **Store (issue copy, status, revisions):** status writes with a stale revision
  fail without change, including after `needsInfo → ready → needsInfo`; a
  repeated write ID succeeds once and a stale one conflicts; a database for
  another repository and an unknown schema version are refused; everything
  survives closing and reopening; damaged rows are reported and replaced by a
  full download.
- **Issue download:** first full download, incremental downloads with the
  overlap, dependency links for ready issues on every poll, `unreadable` links,
  the due flag only on a change, the last good copy after a failed poll, open
  pull requests, `syncIssue`, and the interval with an injected clock.
- **Protocol:** each route's results, input validation, not found, conflicts,
  `state=all`, health without a token, 503 from health when the database is
  closed, the error shape, the body limit, and 401 for a missing or wrong token
  on every other route, from loopback. The token file has mode `0600`, and the
  environment variable wins over it.
- **`ControlPlaneWorkflowState`:** the list in the parent's Testing section for
  this backend, against a fake client: issues, status, `statusSince`,
  `fromPatchmill`, a question before its status, `sync(n)`, a no-op `sync()`,
  remembered revisions, a read before a write, conflicts, separate instances,
  waiting through an outage until the client answers or the signal aborts,
  failing at once with `fail`, a retried write that reuses its write ID, and no
  files written. The triage reply rule tests (`selectTriageCandidates`) run
  against this backend too.
- **State-tracking modes:** each mode's answers. Command tests for each refusal
  and for `status`, `doctor`, and `serve` in control-plane mode.
- **Mode regressions:** label and local state tests stay unchanged, except the
  one approved labels-mode `status` refusal text. New tests prove that `serve`
  in those modes still creates the Session hub and creates no control-plane
  store or client; that `status` and `doctor` in local state mode create no
  control-plane client; and that config parsing rejects `controlPlane.url` in
  those modes.
- **Run data:** the control-plane board shows issues, pull requests, and status
  from the store, reads no run files, and its issue feed reports a status
  change.

## Verification

```sh
devenv shell -- npm test
devenv shell -- npm run lint
devenv shell -- npm run build
```

`package.json` does not change, because `node:sqlite` is part of Node 24 and the
Node floor is already `>=24` (#357). So the Nix build is not required. A manual
check with a real repository: start `patchmill serve` in control-plane mode,
call `/health`, call `GET /v1/issues` with the token, and open the board.

## Visual explanation

The diagram shows the modules of this slice and who calls whom. Solid arrows are
calls in this slice. Dashed arrows are callers that later slices add.

```mermaid
flowchart LR
  subgraph serve["patchmill serve (control-plane mode)"]
    DL["Issue download<br/>poll every 3m, syncIssue(n)"]
    ST[("ControlPlaneStore<br/>SQLite")]
    API["Control-plane API :4281<br/>issues, sync, status, health"]
    RD["Control-plane board state<br/>(createFileRunDataSource seam)"]
    WEB["Web page :4280<br/>no Session hub"]
  end
  REPO["GitHub or Forgejo"] -- "read-only" --> DL
  DL --> ST
  API --> ST
  API -- "sync" --> DL
  RD --> ST
  WEB --> RD
  CL["Client"] -- "Bearer token<br/>repository key" --> API
  WS["ControlPlaneWorkflowState"] --> CL
  STATUS["patchmill status / doctor"] --> CL
  T["triage (#359)"] -.-> WS
  R["patchmill run (#360)"] -.-> WS
```

A status write is a compare-and-set on the issue revision:

```text
POST /v1/status/42 { ifRevision: "17", writeId: "w1", change }
  BEGIN IMMEDIATE
    latest = last status change of #42          (id 17, writeId "w0")
    latest.writeId == "w1"?  -> repeated, revision 17
    latest.id != 17?         -> stale, 409 revision-conflict
    insert change            -> recorded, revision 18
  COMMIT
```

## Companion artifacts

- `GLOSSARY.md`:
  [Control plane, Issue copy, Issue revision, and Status change](../../GLOSSARY.md)

## Planning review

### Entry 1: combined spec and plan review

- **Scope:** the spec and the plan together (stage `implementation`, no gate),
  with the `GLOSSARY.md` entries as a companion.
- **Reviewer:** `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking
  `high`. Base revision `2fedc52` (`origin/main`).
- **Reviewed body SHA-256 (initial pass):** not computed before the pass; the
  pass reviewed the first drafts.
- **Reviewed body SHA-256 (confirmation):** spec
  `609faa4f805852555c235eac751a478ee4bc39e70fc6790537a24d5b2082e23c`, plan
  `86b50bb9653a5b4c43376c4ea6f4c741a0071178ee890a732959dfea1016501c`. The plan
  was compared with that spec.
- **Survey:** the reviewer read the mode object and its exhaustive switches, the
  two `WorkflowState` adapters, `postQuestionThenRecord`, the triage reply
  rules, the local download rules in `src/state/sync.ts`, the web run data and
  issue feed, the `serve`, `status`, and `doctor` commands, and checked
  `node:sqlite` error codes on Node 24.21.0.
- **Findings and dispositions:**
  - B1 (blocker, plan): Task 1 widened `stateTracking` and broke the type check
    until Task 7. Accepted: Task 1 adds a temporary control-plane mode case and
    doctor case, which Tasks 7 and 10 replace.
  - B2 (blocker, plan): no test for "Mode regressions". Accepted: Task 9 and
    Task 10 assert that label and local modes never call `startControlPlane` or
    `connectControlPlane`.
  - S1: download transactions and the unused `onChange`. Accepted: two
    transactions in both documents; `onChange` removed.
  - S2: no poll interval maximum. Accepted: maximum `24h`.
  - S3: no request timeout or abort. Accepted: 60 s timeout and an optional
    `signal` per request.
  - S4: an outage could post a question twice. Accepted: the retry wraps only
    the status request; the test asserts one `commentIssue`.
  - S5: `readBlockers` call order in local mode. Accepted: it takes a function
    for the repository.
  - S6: private files. Accepted: directory `0700`, database `0600`.
  - S7: builder details. Accepted: due flag set by `serve`, no foreign keys,
    comments without a URL ignored, the API store input as a `Pick`, the 503
    error codes, and the 413 test through `node:http`.
  - S8: meaning of `unknown` dependency links. Accepted: noted for #360.
  - S9: glossary. Accepted: Coordinator, SQLite, and `sync(n)` removed; Issue
    copy covers both modes.
  - S10: Task 7 file list and route count. Accepted.
  - S11a (human-only): labels-mode `status` text. Open assumption answered by
    the maintainer: the text changes, with one approved assertion edit.
  - S11b (human-only): README. Open assumption answered by the maintainer:
    README waits for #360 (spec decision 14).
- **Confirmation:** every correction resolved; outcome ready. It raised three
  suggestions, all accepted after the confirmation: N1, `RequestOptions` on
  every client method; N2, the wrong reason for the `24h` maximum removed; N3,
  the token code creates a missing state directory with mode `0700`, with a Task
  4 test. The Testing section now names the approved `status` exception.
- **Inspection limits:** Mermaid read as text; no tests or `tsc` run; README and
  `site/` checked by grep only.
- **Final body SHA-256:** spec
  `5e3d20440733210bfc6dd57c7cbc8fbd02a6fe2eea0ebb5a40b03e51c7195ea6`, plan
  `15d3a4d51a3cdb9f8149fc0e1df89a65534eb7d585b563212014b5ba7168cc6b`. The plan's
  specification hash is the same spec hash.
- **Outcome:** ready.
