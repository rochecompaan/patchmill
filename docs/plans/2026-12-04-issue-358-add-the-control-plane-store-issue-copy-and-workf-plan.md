# Control-plane store, issue copy, and workflow backend Implementation Plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill, task by task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** `patchmill serve` in control-plane mode keeps the Issue copy and the
status log in SQLite, serves them on a token-protected API, and shows them on
the existing board. A `WorkflowState` backend reads and writes through that API.

**Architecture:** New modules in `src/control-plane/`: repository key, store,
issue download, token, log, API server, and client. A new backend,
`ControlPlaneWorkflowState`, in `src/kernel/`. One new seam, the board state, in
`src/web/file-run-data.ts`. Commands ask the state-tracking mode object.

**Tech Stack:** TypeScript on Node 24, `node:sqlite` (`DatabaseSync`),
`node:http`, global `fetch`, `node:test`. No new npm dependency.

**Spec:**
`docs/specs/2026-12-04-issue-358-add-the-control-plane-store-issue-copy-and-workf-design.md`

**Inputs:**

- The spec above, including its Decisions and Visual explanation.
- Parent spec:
  `docs/specs/2026-11-14-issue-356-patchmill-control-plane-prototype-design.md`
  on `origin/main` (read with `git show origin/main:<path>`).
- `GLOSSARY.md` (Control plane, Issue copy, Status change, Issue revision).
- #398 spec for the `run` refusal text:
  `docs/specs/2026-11-21-issue-398-add-a-local-patchmill-run-loop-for-one-runner-pe-design.md`.

## Global Constraints

- Node `>=24` (already set). No npm dependency changes. `package.json` does not
  change.
- `workflow.stateTracking`: `"labels" | "local" | "control-plane"`.
- Defaults: API `127.0.0.1:4281`; DB
  `~/.local/state/patchmill/control-plane.db`; token file
  `~/.local/state/patchmill/control-plane.token` (mode `0600`, 32 random bytes
  in hex); poll interval `3m`, minimum `10s`; body limit 1 MiB (`1_048_576`
  bytes); client URL default `http://127.0.0.1:4281`.
- Env: `PATCHMILL_CONTROL_PLANE_URL`, `PATCHMILL_CONTROL_PLANE_TOKEN`.
- Error codes: `invalid-input` 400, `unauthorized` 401, `not-found` 404,
  `repository-conflict` 409, `revision-conflict` 409, `too-large` 413,
  `internal` 500, `download-failed` 502, `unavailable` 503.
- Revision of an issue with no status change: `"0"`.
- Refusal texts are exactly the ones in the spec's State-tracking mode section.
- Label mode and local state mode tests stay unchanged. Do not edit existing
  assertions, except the one approved labels-mode `status` refusal text in
  Task 7.
- Logs never contain tokens, request headers, or bodies.
- Write prose (help text, messages) in simple English.

## Review Focus

1. **Lost response on a status write.** A retry with the same write ID after the
   first write committed must succeed with the same revision, not conflict. Test
   in Task 2 (store) and Task 6 (backend retry).
2. **Damaged or partial issue copy.** A row with bad JSON must not crash
   `GET /v1/issues`; it must be skipped and replaced by the next full download.
   Test in Task 2 and Task 3.
3. **Wrong or missing token from loopback.** Every route except `/health` gives
   401 with no detail. Test in Task 4 for each route in a loop.
4. **Oversized or malformed JSON body.** 413 before reading a large body; 400
   for invalid JSON. Test in Task 4.
5. **`serve` in label or local mode with control-plane flags, or `--sample`
   without a config file.** Refuse the flags; `--sample` still works with no
   config. Test in Task 9.

---

### Task 1: Config, URL resolution, and repository key

**Files:**

- Modify: `src/config/config.ts` (type, `DEFAULT_CONFIG`, schema,
  `stateTracking` value check, `controlPlane.url` rule)
- Modify: `src/host/origin.ts` (add `originHost`)
- Modify: `src/kernel/state-tracking-mode.ts` (temporary control-plane case, see
  Step 3)
- Modify: `src/cli/commands/doctor/checks.ts` (temporary `control-plane` case)
- Create: `src/control-plane/repository-key.ts`
- Create: `src/control-plane/url.ts`
- Test: `src/config/config.test.ts`, `src/host/origin.test.ts` (create if
  absent), `src/control-plane/repository-key.test.ts`,
  `src/control-plane/url.test.ts`

**Interfaces:**

- Produces:
  - `PatchmillConfig["workflow"]["stateTracking"]`:
    `"labels" | "local" | "control-plane"`.
  - `PatchmillConfig["controlPlane"]`: `{ url: string | null }`, default
    `{ url: null }`.
  - `originHost(runner: CommandRunner, repoRoot: string): Promise<string>` —
    lowercase host name of `origin` (`git@github.com:o/r.git` → `github.com`;
    `https://code.example.org:3000/o/r` → `code.example.org`).
  - `repositoryKey(input: { provider: HostProviderId; host: string; owner: string; repo: string }): string`.
  - `readRepositoryKey(input: { config: PatchmillConfig; host: Pick<Host, "repository">; runner: CommandRunner; repoRoot: string }): Promise<string>`.
  - `DEFAULT_CONTROL_PLANE_URL = "http://127.0.0.1:4281"`.
  - `controlPlaneUrl(config: PatchmillConfig, env: NodeJS.ProcessEnv): string`.
  - `checkControlPlaneUrl(value: string, source: string): string` — throws
    `ConfigError` naming `source`.

- [ ] **Step 1: Write failing tests**
  - `config.test.ts`: `accepts control-plane state tracking` (parse
    `{workflow:{stateTracking:"control-plane"}}` →
    `stateTracking === "control-plane"`, `controlPlane.url === null`);
    `accepts controlPlane.url in control-plane mode`;
    `rejects controlPlane.url in labels and local modes` (message contains
    `controlPlane.url`);
    `rejects a controlPlane.url with credentials, query, fragment, or a non-http scheme`.
  - `origin.test.ts`: `originHost reads scp, ssh, and https origins` with the
    three forms; `originHost rejects an origin without a host`.
  - `repository-key.test.ts`: `repositoryKey lowercases host, owner, and repo` →
    `"github-gh:github.com/rochecompaan/patchmill"` from mixed case.
  - `url.test.ts`: env wins over config; config wins over default; an invalid
    env URL throws with `PATCHMILL_CONTROL_PLANE_URL` in the message.

- [ ] **Step 2: Run**
      `devenv shell -- node --test src/config/config.test.ts src/host/origin.test.ts src/control-plane/*.test.ts`
      — expect FAIL.
- [ ] **Step 3: Implement.** The `controlPlane.url` rule runs after `walk`, next
      to `checkRun`. `originHost` shares URL parsing with `originRepository`;
      extract one private parser instead of copying it. The wider
      `stateTracking` type makes the exhaustive `switch` in
      `stateTrackingMode()` fail the type check, so add a temporary
      `case "control-plane"`: `createWorkflowState` throws "Control-plane mode
      is not available yet.", `statusTitles` returns `WORKFLOW_STATUS_TITLES`,
      `labelsSetup` and `run` are refused with their final texts from the spec,
      `ignoredStatePaths` is empty, and `doctorWorkflowCheck` is
      `"control-plane"`. Widen the `doctorWorkflowCheck` type, and give the
      doctor `switch` a `control-plane` case that fails with "Control-plane
      checks are not available yet." Task 7 replaces the mode case, and Task 10
      replaces the doctor case.
- [ ] **Step 4: Run** the same tests and `devenv shell -- npm run check:types` —
      expect PASS. Existing config tests pass unchanged.
- [ ] **Step 5: Commit**
      `feat(config): add control-plane state tracking and repository key`.

### Task 2: Control-plane store

**Files:**

- Create: `src/control-plane/schema.ts` (migrations, `SCHEMA_VERSION = 1`)
- Create: `src/control-plane/store.ts`
- Test: `src/control-plane/store.test.ts`

**Interfaces:**

- Consumes: `Issue`, `SyncedComment`, `IssueDependency`, `PullRequest` from
  `src/host/types.ts`; `isIssue` from `src/state/records.ts`; `StatusChange`
  from `src/state/store.ts`; `WorkflowStatus`.
- Produces (all methods synchronous; `DatabaseSync` is synchronous):

```ts
export type StoredIssue = Issue & {
  status: WorkflowStatus | "untriaged";
  statusSince?: string;
  revision: string;
  questionUrls: string[];
  dependencies: IssueDependency[] | "unreadable" | "unknown";
};
export type StoredStatusChange = StatusChange & {
  revision: string;
  writeId: string;
  runner?: string;
};
export type DownloadBatch = {
  full: boolean;
  startedAt: string;
  issues: Issue[]; // comments ignored; comments come in `comments`
  comments: SyncedComment[];
  pullRequests: PullRequest[];
};
export type StatusWrite = {
  ifRevision: string;
  writeId: string;
  runner?: string;
  change: Omit<StatusChange, "at">;
};
export type StatusWriteResult =
  | { kind: "recorded" | "repeated"; revision: string }
  | { kind: "stale"; revision: string }
  | { kind: "not-found" };
export class ControlPlaneStoreError extends Error {
  code: "unknown-schema" | "other-repository";
}
export class ControlPlaneStore {
  static open(input: {
    path: string;
    repository: string;
    now: () => Date;
  }): ControlPlaneStore;
  readonly repository: string;
  readonly schemaVersion: number;
  healthy(): boolean; // SELECT 1, false on any error
  cursor(): { fullSyncAt: string; syncedUpTo: string } | undefined;
  damaged(): number[];
  applyDownload(batch: DownloadBatch): { changed: number[] }; // sets due when changed.length > 0
  storeDependencies(reads: Map<number, IssueDependency[] | "unreadable">): void;
  replaceIssue(
    issue: Issue,
    dependencies?: IssueDependency[] | "unreadable",
  ): StoredIssue; // no due flag
  issue(n: number): StoredIssue | undefined;
  issues(filter: { state: "open" | "all" }): StoredIssue[]; // number order, damaged rows skipped
  pullRequests(): PullRequest[];
  syncedAt(): string | null; // cursor.syncedUpTo
  statusHistory(n: number): StoredStatusChange[] | undefined; // undefined when issue unknown
  appendStatus(n: number, write: StatusWrite): StatusWriteResult;
  triageDue(): boolean;
  setTriageDue(): void;
  close(): void;
}
```

- [ ] **Step 1: Write failing tests** (temporary directory per test, injected
      `now`):
  - `opens a new database with WAL and migration 1` — `schemaVersion === 1`,
    `PRAGMA journal_mode` is `wal`, `triageDue() === false` after open (`serve`
    sets the flag, not the store). The file has mode `0600` and a new parent
    directory has mode `0700`.
  - `refuses a database made for another repository` — open with key A, close,
    open with key B → `ControlPlaneStoreError` code `other-repository`.
  - `refuses an unknown schema version` — set `schema_version` to 99 by hand →
    code `unknown-schema`.
  - `applyDownload stores issues, comments, and pull requests` — `issue(1)` has
    comments by URL; `pullRequests()` equals the batch; a comment without a URL
    is not stored.
  - `applyDownload reports only new or different issues and comments` — same
    batch twice → second `changed` is `[]`; edited comment body → `[n]`.
  - `due flag is set only by a changing download` — `setTriageDue` not called on
    an unchanged batch; clear by test helper via SQL, then a changing batch sets
    it.
  - `issue without status is untriaged with revision "0"`.
  - `appendStatus records and returns a new revision; statusSince is the store time`.
  - `appendStatus with a stale revision writes nothing` — including the sequence
    `needsInfo → ready → needsInfo`: the writer that read the first `needsInfo`
    revision gets `stale`, history length unchanged.
  - `appendStatus repeats the latest write ID` — same `writeId` twice → second
    `repeated` with the first revision; history has one row.
  - `appendStatus for an unknown issue is not-found`.
  - `questionUrls lists every recorded question URL`.
  - `dependencies record read, unreadable, and unknown`.
  - `a damaged row is skipped and listed` — write invalid JSON into `labels`
    with SQL → `issues()` omits it, `damaged()` contains it.
  - `full download removes damaged rows the repository did not return` — and the
    removed issue's status history stays.
  - `everything survives close and reopen` — issues, comments, pull requests,
    statuses, revisions, cursor, due flag.
- [ ] **Step 2: Run**
      `devenv shell -- node --test src/control-plane/store.test.ts` — expect
      FAIL.
- [ ] **Step 3: Implement.** Pragmas: `journal_mode = WAL`,
      `busy_timeout = 5000`, `synchronous = FULL`. Define no foreign keys:
      `status_changes` must never lose rows when an issue row is removed. Create
      the parent directory with mode `0700` when it is missing, and the file
      with mode `0600` before `DatabaseSync` opens it. Migration 1 inserts the
      `triage_lock` row with `due = 0`. Every write is
      `BEGIN IMMEDIATE … COMMIT` with `ROLLBACK` on throw. Tables as in the
      spec's Control-plane store section;
      `status_changes.id INTEGER PRIMARY KEY AUTOINCREMENT`; `triage_lock` has
      `id INTEGER PRIMARY KEY CHECK (id = 1)` and `due INTEGER NOT NULL`. Store
      the repository key and cursor in `meta`. "Different" compares the stored
      row's fields with the incoming values. A full download replaces an issue's
      comments with the batch; an incremental one upserts by URL. A comment for
      an issue not in the copy is ignored, as in `src/state/sync.ts`. A comment
      without a URL is ignored.
- [ ] **Step 4: Run** the tests — expect PASS. Confirm no `ExperimentalWarning`
      is printed on Node 24.
- [ ] **Step 5: Commit**
      `feat(control-plane): add the SQLite store for the issue copy and status log`.

### Task 3: Issue download and polling

**Files:**

- Create: `src/control-plane/log.ts`
- Create: `src/control-plane/issue-download.ts`
- Test: `src/control-plane/issue-download.test.ts`,
  `src/control-plane/log.test.ts`

**Interfaces:**

- Consumes: `ControlPlaneStore` (Task 2); `SYNC_OVERLAP_MS` from
  `src/state/sync.ts`.
- Produces:

```ts
// log.ts
export type ControlPlaneLog = (entry: {
  level: "info" | "warn" | "error";
  op: "start" | "poll" | "sync" | "status" | "due" | "request";
  [field: string]: string | number | boolean | undefined;
}) => void;
export function createControlPlaneLog(
  write: (line: string) => void,
  now: () => Date,
): ControlPlaneLog;

// issue-download.ts
export class DownloadError extends Error {}
export type PollResult =
  | { kind: "ok"; full: boolean; changed: number[] }
  | { kind: "failed"; error: string };
export type IssueDownload = {
  poll(): Promise<PollResult>;
  syncIssue(n: number): Promise<StoredIssue>;
};
export function createIssueDownload(input: {
  host: Pick<
    Host,
    | "listIssuesSince"
    | "listCommentsSince"
    | "listOpenPullRequests"
    | "viewIssue"
    | "listIssueDependencies"
  >;
  store: ControlPlaneStore;
  now: () => Date;
  log: ControlPlaneLog;
}): IssueDownload;
export type PollClock = { after(ms: number, fn: () => void): () => void };
export function startPolling(input: {
  download: IssueDownload;
  intervalMs: number;
  clock: PollClock;
  log: ControlPlaneLog;
}): { stop(): Promise<void> };
export function parseDuration(text: string): number; // ms; throws below 10s or above 24h
```

- [ ] **Step 1: Write failing tests** with an in-memory fake host that records
      `since` values:
  - `first poll is a full download` — `listIssuesSince(undefined)`.
  - `later polls are incremental with the overlap` — `since` equals
    `syncedUpTo − SYNC_OVERLAP_MS`.
  - `a damaged row makes the next poll full`.
  - `every poll reads dependency links of open ready issues only` — statuses set
    with `store.appendStatus`; calls recorded for `ready` issues each poll.
  - `a failed dependency read marks that issue unreadable and the poll succeeds`.
  - `a failed issue, comment, or pull-request listing keeps the last good copy`
    — `poll()` returns `failed`; `issues()` and `pullRequests()` unchanged;
    cursor unchanged; a `warn` log entry with `op: "poll"`.
  - `the due flag is set only when a poll changes something`.
  - `syncIssue stores the issue and its links and does not set the due flag`.
  - `syncIssue throws DownloadError when viewIssue fails`.
  - `downloads run one at a time` — start `poll()` and `syncIssue()`; the fake
    host sees no overlap.
  - `startPolling polls at once and then after each interval` — fake clock;
    `stop()` waits for a running poll and schedules no more.
  - `parseDuration` accepts `10s`, `3m`, `1h`, `24h`; rejects `9s`, `0m`, `3`,
    `1d`, `25h`, and `600h`.
  - `log writes one JSON line and drops token-like fields` — the entry keys
    `token`, `authorization`, `headers`, and `body` are not written.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** Serialize downloads with a promise chain. Read the
      ready set after `applyDownload`, then call `storeDependencies`. These are
      two transactions, as the spec says.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit**
      `feat(control-plane): download the issue copy on a poll interval`.

### Task 4: Token, protocol types, and the API server

**Files:**

- Create: `src/control-plane/token.ts`
- Create: `src/control-plane/protocol.ts`
- Create: `src/control-plane/api-server.ts`
- Test: `src/control-plane/token.test.ts`,
  `src/control-plane/api-server.test.ts`

**Interfaces:**

- Consumes: Tasks 2 and 3; `isLoopback` from `src/web/request-policy.ts`.
- Produces:

```ts
// token.ts
export const DEFAULT_STATE_DIR: () => string; // join(homedir(), ".local/state/patchmill")
export function resolveControlPlaneToken(input: {
  env: NodeJS.ProcessEnv;
  create: boolean;
  path?: string;
}): Promise<string>;

// protocol.ts
export type IssueRecord = Issue & {
  status: WorkflowStatus | "untriaged";
  statusSince?: string;
  revision: string;
  questionUrls: string[];
};
export type IssuesResponse = { issues: IssueRecord[]; syncedAt: string | null };
export type StatusHistoryResponse = { changes: StoredStatusChange[] };
export type StatusWriteRequest = {
  repository: string;
  ifRevision: string;
  writeId: string;
  runner?: string;
  change: Omit<StatusChange, "at">;
};
export type StatusWriteResponse = { revision: string };
export const ERROR_STATUS: Record<ErrorCode, number>;
export type ErrorCode =
  | "invalid-input"
  | "unauthorized"
  | "not-found"
  | "repository-conflict"
  | "revision-conflict"
  | "too-large"
  | "internal"
  | "download-failed"
  | "unavailable";
export type ErrorBody = { error: { code: ErrorCode; message: string } };
export const MAX_BODY_BYTES = 1_048_576;

// api-server.ts
export function startControlPlaneApi(input: {
  host: string;
  port: number;
  token: string;
  store: Pick<
    ControlPlaneStore,
    | "repository"
    | "healthy"
    | "issue"
    | "issues"
    | "syncedAt"
    | "statusHistory"
    | "appendStatus"
  >;
  download: Pick<IssueDownload, "syncIssue">;
  log: ControlPlaneLog;
}): Promise<{ url: string; networkExposed: boolean; close(): Promise<void> }>;
```

`IssueRecord` omits `StoredIssue.dependencies` in this slice.

- [ ] **Step 1: Write failing tests.** Start the API on `127.0.0.1` port `0`
      with a temporary store and a fake download. Use `fetch`.
  - Token: `env token wins over the file`; `a blank env token is ignored`;
    `create writes a 64-hex-character file with mode 0600`
    (`(await stat(path)).mode & 0o777 === 0o600`);
    `create false without a token rejects with a message naming PATCHMILL_CONTROL_PLANE_TOKEN`;
    `an existing file is reused`;
    `create makes a missing state directory with mode 0700`.
  - `health needs no token and returns {ok:true}`;
    `health returns 503 after the store is closed` (close the store, keep the
    server).
  - `every route except health answers 401 without or with a wrong token` — loop
    over the five routes; body is `{error:{code:"unauthorized",…}}`, with no
    other detail.
  - `a missing repository key is 400 and another key is 409 repository-conflict`.
  - `GET /v1/issues returns open issues with status, revision, and questionUrls`;
    `state=all also returns closed issues`; `an unknown state is 400`.
  - `GET /v1/issues/{n} returns a closed issue`; `unknown issue is 404`;
    `n that is not a positive integer is 400`.
  - `POST /v1/issues/{n}/sync returns the stored issue`;
    `a DownloadError is 502 download-failed`.
  - `GET /v1/status/{n} returns the history oldest first`.
  - `POST /v1/status/{n}` records and returns `{revision}`; stale revision is
    409 `revision-conflict` and writes nothing; repeated write ID returns the
    same revision; missing `ifRevision`, missing `writeId`, unknown status,
    non-string summary, and non-array warnings are 400.
  - `a body over 1 MiB is 413 too-large` (send the request with `node:http`
    `request` and a `Content-Length` over the limit, not with `fetch`, so an
    early answer cannot reset an upload in progress); `invalid JSON is 400`.
  - `an unknown route is 404 not-found`.
  - `a store error gives 503 unavailable and no stack trace` (fake store method
    throws an `Error` with `code: "ERR_SQLITE_ERROR"`, and another with
    `code: "ERR_INVALID_STATE"`); `any other throw gives 500 internal`.
  - `the log records conflicts and errors without the token` — capture log
    lines; none contains the token string.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** Compare tokens with `timingSafeEqual` on SHA-256
      digests. Check the token before reading the body. Read at most
      `MAX_BODY_BYTES`. `networkExposed` is `!isLoopback(address)`. `close()`
      closes idle connections.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit**
      `feat(control-plane): serve issue, status, and health routes with a bearer token`.

### Task 5: Client

**Files:**

- Create: `src/control-plane/client.ts`
- Test: `src/control-plane/client.test.ts`

**Interfaces:**

- Consumes: Tasks 1 and 4.
- Produces:

```ts
export type ControlPlaneErrorKind =
  | "transport"
  | "unavailable"
  | "conflict"
  | "not-found"
  | "invalid"
  | "unauthorized"
  | "download-failed"
  | "internal";
export class ControlPlaneError extends Error {
  kind: ControlPlaneErrorKind;
  code?: ErrorCode;
}
export interface ControlPlaneClient {
  readonly url: string;
  health(options?: RequestOptions): Promise<void>;
  issues(
    filter?: { state: "open" | "all" },
    options?: RequestOptions,
  ): Promise<IssuesResponse>;
  issue(n: number, options?: RequestOptions): Promise<IssueRecord>;
  syncIssue(n: number, options?: RequestOptions): Promise<IssueRecord>;
  statusHistory(
    n: number,
    options?: RequestOptions,
  ): Promise<StoredStatusChange[]>;
  setStatus(
    n: number,
    write: Omit<StatusWriteRequest, "repository">,
    options?: RequestOptions,
  ): Promise<StatusWriteResponse>;
}
export type RequestOptions = { signal?: AbortSignal };
export const REQUEST_TIMEOUT_MS = 60_000;
export function createControlPlaneClient(input: {
  url: string;
  token: string;
  repository: string;
  fetch?: typeof fetch;
  timeoutMs?: number; // default REQUEST_TIMEOUT_MS
}): ControlPlaneClient;
export function connectControlPlane(input: {
  config: PatchmillConfig;
  env: NodeJS.ProcessEnv;
  host: Pick<Host, "repository">;
  runner: CommandRunner;
  repoRoot: string;
}): ControlPlaneClient;
```

- [ ] **Step 1: Write failing tests** against a real `startControlPlaneApi` on
      port 0 (Task 4), plus a fake `fetch` for transport cases:
  - `client reads issues, one issue, history, and writes status`.
  - `client maps 409, 404, 400, 401, 502, 503, and 500 to kinds`.
  - `a rejected fetch is a transport error`.
  - `a request that takes longer than timeoutMs is a transport error` (fake
    `fetch` that waits for its signal; `timeoutMs: 20`).
  - `an aborted signal cancels the request in flight as a transport error`.
  - `GET requests carry ?repository= and POST bodies carry repository`.
  - `connectControlPlane resolves URL, token, and key once` — fake runner and
    host count calls across two client calls.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** `connectControlPlane` caches one promise of
      `{url, token, repository}`; a failed resolution is not cached. Pass
      `AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])` to `fetch`.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(control-plane): add a typed client`.

### Task 6: `ControlPlaneWorkflowState`

**Files:**

- Create: `src/kernel/control-plane-workflow.ts`
- Test: `src/kernel/control-plane-workflow.test.ts`

**Interfaces:**

- Consumes: `ControlPlaneClient`, `ControlPlaneError` (Task 5);
  `postQuestionThenRecord` from `src/kernel/question.ts`; `WorkflowState`.
- Produces:

```ts
export type OutagePolicy =
  | { kind: "fail" }
  | {
      kind: "wait";
      signal: AbortSignal;
      sleep(ms: number, signal: AbortSignal): Promise<void>;
      random(): number;
    };
export class ControlPlaneWorkflowState implements WorkflowState {
  constructor(input: {
    client: ControlPlaneClient;
    host: Pick<Host, "commentIssue">;
    outages: OutagePolicy;
    newWriteId?: () => string;
  });
}
```

Backoff for `wait`: delay `min(30_000, 1_000 * 2 ** (attempt - 1))`, scaled by
`0.5 + random() / 2`. When `signal` aborts, reject with the signal's reason. In
`wait` mode every client call gets `{ signal }`. In `setStatus`, the retry wraps
only the client's `setStatus` call inside the `record` step of
`postQuestionThenRecord`, never the question post.

- [ ] **Step 1: Write failing tests** with an in-memory fake client:
  - `openIssues maps status, statusSince, and fromPatchmill from questionUrls`.
  - `issue(n) returns a closed issue`.
  - `setStatus posts the question through the Host before the status` — call
    order `commentIssue`, then `setStatus` with `change.questionUrl`.
  - `a failed question post rejects and records no status`.
  - `setStatus sends the remembered revision and remembers the new one` — two
    writes: second `ifRevision` equals the first response revision.
  - `setStatus reads an unread issue first`.
  - `a conflict rejects with "Status update failed: issue #N changed since Patchmill read it."`
  - `separate instances do not share revisions`.
  - `sync(n) calls syncIssue and remembers its revision`;
    `sync() makes no call`.
  - `wait: a transport error is retried until the client answers` — fake sleep
    records delays `[≤1000, ≤2000, …]`, capped at 30000.
  - `wait: an abort stops the retries and rejects`.
  - `wait: a conflict is not retried`.
  - `wait: a retried status write reuses its write ID` — first `setStatus`
    rejects with transport after the fake committed; second call sees
    `repeated`; `commentIssue` was called once.
  - `fail: a transport or unavailable error rejects at once`.
  - `writes no files` — run all calls with `process.cwd()` set to an empty temp
    directory and assert it stays empty.
  - `selectTriageCandidates reads this backend` — import
    `selectTriageCandidates` from `src/kernel/triage.ts`; an issue in
    `needsInfo` with a newer trusted reply and a Patchmill question URL comment
    is a candidate; one whose only newer comment is the Patchmill question is
    not.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit**
      `feat(kernel): add the control-plane workflow state backend`.

### Task 7: Mode object answers and command refusals

**Files:**

- Modify: `src/kernel/state-tracking-mode.ts` (control-plane mode, new answers,
  `WorkflowStateInput` optional `runner` and `env`)
- Modify: `src/cli/commands/release/main.ts`,
  `src/cli/commands/run-once/main.ts`, `src/cli/commands/triage/main.ts`,
  `src/cli/commands/labels/main.ts` (text comes from the mode),
  `src/cli/commands/status/main.ts` (labels-mode refusal reads `status.reason`)
- Test: `src/kernel/state-tracking-mode.test.ts`, the command `main.test.ts`
  files (new cases only)

**Interfaces:**

- Consumes: Tasks 5 and 6.
- Produces on `StateTrackingMode`:

```ts
type Gate = { allowed: true } | { allowed: false; reason: string };
readonly release: Gate;
readonly runOnce: Gate;
readonly interactiveRunOnce: Gate;
readonly triage: Gate;
readonly status: { kind: "local" } | { kind: "control-plane" } | { kind: "refused"; reason: string };
readonly serve: "file" | "control-plane";
readonly doctorWorkflowCheck: "labels" | "state" | "control-plane";
```

Control-plane `createWorkflowState` returns
`new ControlPlaneWorkflowState({ client: connectControlPlane({ config, env: input.env ?? process.env, host, runner: input.runner ?? runCommand, repoRoot }), host, outages: { kind: "fail" } })`.

- [ ] **Step 1: Write failing tests:** each mode's full answer table from the
      spec; exact refusal texts; control-plane `createWorkflowState` returns a
      `ControlPlaneWorkflowState` and does not call the runner until first use.
      Command tests in control-plane mode (temporary repo with config):
      `release`, plain `run-once`, `run-once --interactive`, `triage`, and
      `labels setup` exit 1 with their text, and the fake runner records no
      `gh`/`tea` call and no lock file is created. `run` keeps #398's text.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** Each command checks its gate right after
      `loadConfig`. `status` in labels mode reads `status.reason`, which is the
      new text 'patchmill status requires workflow.stateTracking "local" or
      "control-plane".' Update the one assertion in
      `src/cli/commands/status/main.test.ts` (around line 184) to that text; the
      maintainer approved this single change.
- [ ] **Step 4: Run** `devenv shell -- npm test` — expect PASS with existing
      tests unchanged except that one status assertion.
- [ ] **Step 5: Commit**
      `feat(cli): answer control-plane mode in the mode object and refuse later-slice commands`.

### Task 8: Board state seam and control-plane run data

**Files:**

- Modify: `src/web/file-run-data.ts` (board state input)
- Modify: `src/web/file-run-observations.ts` (export `emptyObservation`)
- Modify: `src/web/file-issue-detail.ts` (`readsRunFiles` input)
- Create: `src/web/control-plane-board.ts`
- Test: `src/web/control-plane-board.test.ts`

**Interfaces:**

- Consumes: `ControlPlaneStore` (Task 2).
- Produces:

```ts
// file-run-data.ts
export type BoardState = {
  read(): Promise<{
    issues: readonly Issue[];
    pullRequests: readonly PullRequest[];
    syncedAt: string | null;
  }>;
  roles(issue: Issue): Promise<readonly WorkflowStatus[]>;
  fingerprint(issue: number): Promise<string>;
  readonly readsRunFiles: boolean;
  checkRepository(): Promise<void>;
};
// createFileRunDataSource gains optional `board?: BoardState`; without it, it
// builds today's file adapter from its existing inputs.

// control-plane-board.ts
export function createControlPlaneBoardState(input: {
  store: ControlPlaneStore;
}): BoardState;
```

`roles` returns `[status]` for a stored status and `[]` for `untriaged`.
`fingerprint` hashes the stored issue, its revision, and `pullRequests()`.

- [ ] **Step 1: Write failing tests** with a temporary store, a git fixture repo
      (`test-support/git-fixture.ts`), and `test-support/feed-clock.ts`:
  - `snapshot shows open issues, pull requests, and status from the store` — a
    `ready` issue appears with its role; an `unsuitable` one is hidden, as in
    the file source.
  - `snapshot reads no run files` — create `.patchmill/runs/issue-1/` with a
    progress file; the detail thread is empty and `run` is the empty
    observation.
  - `snapshot says sessions false and uses the store's syncedAt`.
  - `subscribe reports an update after a status change` — append a status,
    advance the feed clock one tick, receive an `IssueUpdate`.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** Move today's `cache`, `readWorkflowRoles`,
      `issueFingerprint`, and `checkRepository` into a private file adapter in
      `file-run-data.ts`. When `readsRunFiles` is false, `observeIssue` uses
      `emptyObservation()` and `readIssueDetail` reads no records or history.
- [ ] **Step 4: Run** `devenv shell -- node --test src/web/*.test.ts` — expect
      PASS; existing web tests unchanged.
- [ ] **Step 5: Commit**
      `feat(web): show the control-plane issue copy on the board`.

### Task 9: `serve` in control-plane mode

**Files:**

- Modify: `src/cli/commands/serve/args.ts`, `src/cli/commands/serve/main.ts`,
  `src/cli/commands/serve/source.ts`
- Create: `src/cli/commands/serve/control-plane.ts`
- Test: `src/cli/commands/serve/args.test.ts`,
  `src/cli/commands/serve/main.test.ts`,
  `src/cli/commands/serve/control-plane.test.ts`

**Interfaces:**

- Consumes: Tasks 1–5 and 8.
- Produces:

```ts
// args.ts
export type ServeFlags = {
  host: string;
  port: number;
  sample: boolean;
  apiHost?: string;
  apiPort?: number;
  db?: string;
  pollIntervalMs?: number;
};
// control-plane.ts
export function startControlPlane(input: {
  config: PatchmillConfig;
  repoRoot: string;
  runner: CommandRunner;
  env: NodeJS.ProcessEnv;
  flags: ServeFlags;
  output: CliOutput;
  host?: Host;
  now?: () => Date;
  clock?: PollClock;
}): Promise<{
  apiUrl: string;
  apiExposed: boolean;
  source: RunDataSource;
  presence: Presence;
  close(): Promise<void>;
}>;
```

- [ ] **Step 1: Write failing tests:**
  - args: new flags parse; duplicate, missing value, bad port, and bad duration
    are refused; `--api-host` uses the same host rule as `--host`.
  - main (label and local config): control-plane flags are refused with the
    spec's text; the Session hub is still created (`createSource` returns
    `sessions`) — unchanged behaviour; and an injected `startControlPlane` spy
    (new optional `ServeMainOptions.startControlPlane`) is never called. This
    proves the parent's "Mode regressions": no control-plane store or client in
    those modes.
  - main: `--sample` without a config file still starts; `--sample` with a
    control-plane config is refused with "--sample does not work in
    control-plane mode."
  - control-plane (fake host, temp `--db`, `PATCHMILL_CONTROL_PLANE_TOKEN` in
    env, ports 0): `startControlPlane` opens the store, sets the due flag,
    serves `/health`, runs the first poll, and the returned source's snapshot
    has `sessions: false`; `close()` stops polling and closes the store; a
    database for another repository refuses to start; a busy API port refuses to
    start; a non-loopback `--api-host` prints the network warning; without the
    env token, the token file is created under a temp `HOME`; the start log line
    has the schema version, database path, repository key, and API address and
    no token.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** `main` loads the config (for `--sample`, only when
      the file exists), asks `stateTrackingMode(config).serve`, and in
      `control-plane` calls `startControlPlane`, then `startServeServer` with
      its `source` and `presence` and no `sessions`. Print
      `Patchmill control-plane API: <url>` and the board line. On stop, close
      the web server first, then `close()`. Update `HELP` with the new options.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(serve): run the control plane beside the board`.

### Task 10: `status` and `doctor` in control-plane mode

**Files:**

- Modify: `src/cli/commands/status/main.ts`,
  `src/cli/commands/status/blockers.ts`
- Modify: `src/cli/commands/doctor/checks.ts`
- Test: `src/cli/commands/status/main.test.ts`,
  `src/cli/commands/doctor/checks.test.ts` (new cases only)

**Interfaces:**

- Consumes: Tasks 5 and 7.
- Produces:
  - `readBlockers(candidates: number[], host: BlockerHost, repository: () => Promise<string>, statusOf: (n: number) => Promise<string | undefined>, warn): Promise<Map<number, string>>`
    — local mode passes a function that calls `checkStateRepository(...)`, and a
    `StateStore` lookup. `readBlockers` calls `repository()` only when there are
    candidates, inside today's try/catch, so a failure keeps today's "Cannot
    read blockers" warning and "Blockers unknown" result, and the call order in
    local state mode does not change.
  - `status` and `doctor` take an optional injected
    `connectControlPlane?: typeof connectControlPlane` in their options for
    tests.

- [ ] **Step 1: Write failing tests** with a fake client:
  - status: list shows "Synced up to …" and one row per issue with a status;
    `--all` asks `state=all`; `--issue N` prints the history; unknown issue
    prints "Issue #N is not in the control plane's issue copy." and exits 1;
    blockers use the client's statuses for notes.
  - doctor: `control plane` check passes with the URL; fails on transport, 503,
    `unauthorized`, and `repository-conflict` with a reason; the labels and
    state checks do not run; no excludes path for state. This replaces the
    temporary doctor case from Task 1.
  - mode regressions: in local state mode, `status` and `doctor` never call the
    injected `connectControlPlane` spy.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `devenv shell -- npm test` — expect PASS; local-mode
      status and doctor tests unchanged.
- [ ] **Step 5: Commit**
      `feat(cli): read status and check doctor through the control plane`.

### Task 11: Final verification

- [ ] **Step 1:** `devenv shell -- npm test` — PASS.
- [ ] **Step 2:** `devenv shell -- npm run lint` — PASS.
- [ ] **Step 3:** `devenv shell -- npm run build` — PASS.
- [ ] **Step 4:**
      `git diff origin/main -- package.json package-lock.json npm-shrinkwrap.json`
      is empty, so the Nix build is not required.
- [ ] **Step 5:** Manual check in a scratch checkout with
      `workflow.stateTracking: "control-plane"`:
      `patchmill serve --db /tmp/cp.db`, `curl http://127.0.0.1:4281/health`,
      `curl -H "Authorization: Bearer $(cat ~/.local/state/patchmill/control-plane.token)" "http://127.0.0.1:4281/v1/issues?repository=<key>"`,
      and open the board URL. Record the result in the pull request.

## Verification choice

Automated tests cover the store, download, HTTP contract, token boundary,
backend, mode answers, run data, and commands, because these are production
behaviour with error handling and a security boundary. Help text and the
glossary are checked by reading and lint, not by tests.

## Visual explanation

Task order and dependencies. Each arrow means "needs".

```mermaid
flowchart TD
  T1["1 Config, URL, repository key"]
  T2["2 Store"]
  T3["3 Download + log"]
  T4["4 Token + API"]
  T5["5 Client"]
  T6["6 Workflow backend"]
  T7["7 Mode answers + refusals"]
  T8["8 Board state seam"]
  T9["9 serve"]
  T10["10 status + doctor"]
  T11["11 Verification"]
  T3 --> T2
  T4 --> T2
  T4 --> T3
  T5 --> T1
  T5 --> T4
  T6 --> T5
  T7 --> T6
  T8 --> T2
  T9 --> T1
  T9 --> T5
  T9 --> T8
  T9 --> T7
  T10 --> T7
  T11 --> T9
  T11 --> T10
```

```text
src/control-plane/        owns the control plane (Tasks 1–5)
├── repository-key.ts     key format and origin host
├── url.ts                client URL resolution
├── schema.ts, store.ts   every SQL statement and transaction
├── issue-download.ts     host reads → store, polling
├── log.ts                JSON log lines
├── token.ts              env or 0600 file
├── protocol.ts           wire types and error codes
├── api-server.ts         HTTP, token, key, validation
└── client.ts             HTTP → typed results
src/kernel/control-plane-workflow.ts   WorkflowState backend (Task 6)
src/kernel/state-tracking-mode.ts      mode answers (Task 7)
src/web/control-plane-board.ts         board state adapter (Task 8)
src/cli/commands/serve/control-plane.ts startup and shutdown (Task 9)
```

## Companion artifacts

None beyond the spec's `GLOSSARY.md` update.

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
