import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  Issue,
  IssueComment,
  IssueDependency,
  PullRequest,
  SyncedComment,
} from "../host/types.ts";
import type { WorkflowStatus } from "../kernel/workflow-state.ts";
import { isIssue } from "../state/records.ts";
import type { StatusChange } from "../state/store.ts";
import {
  activeAssignmentOf,
  activeAssignments,
  countActive,
  insertAssignment,
  markAbandoned,
  markCompleted,
  readAssignment,
  selectableIssues,
  setPaused,
  type AssignmentResult,
} from "./assignment-store.ts";
import {
  DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER,
  type Assignment,
  type AssignmentMode,
  type AssignmentRow,
} from "./protocol.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import {
  forceReleaseTriageLock,
  readTriageLock,
  releaseTriageLock,
  renewTriageLock,
  takeTriageLock,
  TRIAGE_LEASE_MS,
  type ForceReleaseTriageLockResult,
  type LockContext,
  type ReleaseTriageLockResult,
  type RenewTriageLockResult,
  type TakeTriageLockResult,
  type TriageLockState,
} from "./triage-lock-store.ts";

export type DependencyRead = IssueDependency[] | "unreadable";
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
  /** The issues' own `comments` are ignored; comments come in `comments`. */
  issues: Issue[];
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
  | { kind: "not-found" }
  /** `runner` names the holder of the active assignment, when one exists. */
  | { kind: "ownership-conflict"; runner?: string };
export type { AssignmentResult };
export type NextAssignmentResult =
  | { kind: "assigned"; assignment: Assignment; issue: StoredIssue }
  | { kind: "none" }
  | { kind: "at-capacity" };
export type DownloadCursor = { fullSyncAt: string; syncedUpTo: string };

export class ControlPlaneStoreError extends Error {
  readonly code: "unknown-schema" | "other-repository";
  constructor(code: ControlPlaneStoreError["code"], message: string) {
    super(message);
    this.name = "ControlPlaneStoreError";
    this.code = code;
  }
}

type IssueRow = {
  number: number;
  title: string;
  body: string;
  labels: string;
  state: string;
  url: string;
  author: string;
  created_at: string;
  dependency_state: string;
};
type CommentRow = {
  url: string;
  issue: number;
  author: string;
  body: string;
  created_at: string;
};
type StatusRow = {
  id: number;
  write_id: string;
  at: string;
  status: string;
  run_id: string | null;
  summary: string | null;
  cost: string | null;
  warnings: string | null;
  question_url: string | null;
  runner: string | null;
};

const ISSUE_COLUMNS =
  "number, title, body, labels, state, url, author, created_at, dependency_state";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Owns the control-plane SQLite database and every transaction. No other
 * module runs SQL.
 */
export class ControlPlaneStore {
  readonly repository: string;
  readonly schemaVersion: number;
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly triageLeaseMs: number;
  private readonly maxAssignmentsPerRunner: number;
  private open = true;

  private constructor(
    db: DatabaseSync,
    repository: string,
    now: () => Date,
    schemaVersion: number,
    limits: { triageLeaseMs: number; maxAssignmentsPerRunner: number },
  ) {
    this.db = db;
    this.repository = repository;
    this.now = now;
    this.schemaVersion = schemaVersion;
    this.triageLeaseMs = limits.triageLeaseMs;
    this.maxAssignmentsPerRunner = limits.maxAssignmentsPerRunner;
  }

  static open(input: {
    path: string;
    repository: string;
    now: () => Date;
    /** The triage lock lease; 10 minutes unless a test sets it. */
    triageLeaseMs?: number;
    /** Runner capacity; `DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER` by default. */
    maxAssignmentsPerRunner?: number;
  }): ControlPlaneStore {
    const dir = dirname(input.path);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
    }
    if (!existsSync(input.path)) closeSync(openSync(input.path, "a", 0o600));
    const db = new DatabaseSync(input.path);
    try {
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("PRAGMA synchronous = FULL");
      const version = migrate(db, input.repository);
      return new ControlPlaneStore(db, input.repository, input.now, version, {
        triageLeaseMs: input.triageLeaseMs ?? TRIAGE_LEASE_MS,
        maxAssignmentsPerRunner:
          input.maxAssignmentsPerRunner ?? DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER,
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /** Runs one query; false on any error, for example a closed database. */
  healthy(): boolean {
    try {
      this.db.prepare("SELECT 1").get();
      return true;
    } catch {
      return false;
    }
  }

  cursor(): DownloadCursor | undefined {
    const fullSyncAt = this.meta("fullSyncAt");
    const syncedUpTo = this.meta("syncedUpTo");
    return fullSyncAt && syncedUpTo ? { fullSyncAt, syncedUpTo } : undefined;
  }

  syncedAt(): string | null {
    return this.meta("syncedUpTo") ?? null;
  }

  /** Numbers of issue rows that cannot be read. */
  damaged(): number[] {
    return this.issueRows()
      .filter((row) => this.parseIssue(row) === undefined)
      .map((row) => row.number);
  }

  /** Stores one download. Sets the due flag when an issue or comment changed. */
  applyDownload(batch: DownloadBatch): {
    changed: number[];
    removed: number[];
  } {
    return this.write(() => {
      const downloadedAt = this.now().toISOString();
      const damaged = batch.full ? this.damaged() : [];
      const changed = new Set<number>();
      for (const issue of batch.issues)
        if (this.upsertIssue(issue, downloadedAt)) changed.add(issue.number);
      if (batch.full) {
        for (const issue of batch.issues) {
          const kept = new Set(
            batch.comments
              .filter((comment) => comment.issue === issue.number)
              .map((comment) => comment.url),
          );
          for (const { url } of this.db
            .prepare("SELECT url FROM comments WHERE issue = ?")
            .all(issue.number) as { url: string }[]) {
            if (kept.has(url)) continue;
            this.db.prepare("DELETE FROM comments WHERE url = ?").run(url);
            changed.add(issue.number);
          }
        }
      }
      for (const comment of batch.comments) {
        if (!comment.url || !this.hasIssue(comment.issue)) continue;
        if (this.upsertComment(comment)) changed.add(comment.issue);
      }
      const removed: number[] = [];
      if (batch.full) {
        const returned = new Set(batch.issues.map((issue) => issue.number));
        for (const n of damaged) {
          if (returned.has(n)) continue;
          this.removeIssue(n);
          removed.push(n);
        }
      }
      this.db.exec("DELETE FROM pull_requests");
      for (const pull of batch.pullRequests)
        this.db
          .prepare(
            "INSERT OR REPLACE INTO pull_requests (number, data) VALUES (?, ?)",
          )
          .run(pull.number, JSON.stringify(pull));
      const previous = this.cursor();
      this.setMeta(
        "fullSyncAt",
        batch.full || !previous ? batch.startedAt : previous.fullSyncAt,
      );
      this.setMeta("syncedUpTo", batch.startedAt);
      if (changed.size > 0)
        this.db.exec("UPDATE triage_lock SET due = 1 WHERE id = 1");
      return { changed: [...changed].sort((a, b) => a - b), removed };
    });
  }

  /** Stores dependency links read after a download. Unknown issues are skipped. */
  storeDependencies(reads: Map<number, DependencyRead>): void {
    this.write(() => {
      for (const [n, read] of reads) this.setDependencies(n, read);
    });
  }

  /** Replaces one issue and its comments, for `sync(n)`. Never sets the due flag. */
  replaceIssue(issue: Issue, dependencies?: DependencyRead): StoredIssue {
    this.write(() => this.storeIssueCopy(issue, dependencies));
    const stored = this.issue(issue.number);
    if (!stored)
      throw new Error(`Cannot read issue #${issue.number} after storing it`);
    return stored;
  }

  issue(n: number): StoredIssue | undefined {
    const row = this.db
      .prepare(`SELECT ${ISSUE_COLUMNS} FROM issues WHERE number = ?`)
      .get(n) as IssueRow | undefined;
    if (!row) return undefined;
    const issue = this.parseIssue(row);
    return issue && this.stored(issue, row);
  }

  /** Issues in number order. Damaged rows are skipped. */
  issues(filter: { state: "open" | "all" }): StoredIssue[] {
    const issues: StoredIssue[] = [];
    for (const row of this.issueRows()) {
      const issue = this.parseIssue(row);
      if (!issue) continue;
      if (filter.state === "open" && issue.state !== "open") continue;
      issues.push(this.stored(issue, row));
    }
    return issues;
  }

  /** The issues that Issue selection can assign now, in its order. */
  selectable(): number[] {
    return selectableIssues(this.db, this.repository);
  }

  pullRequests(): PullRequest[] {
    return (
      this.db
        .prepare("SELECT data FROM pull_requests ORDER BY number")
        .all() as { data: string }[]
    ).flatMap((row) => {
      const pull = parseJson(row.data);
      return typeof pull === "object" && pull !== null
        ? [pull as PullRequest]
        : [];
    });
  }

  /** The full status history, oldest first, or undefined for an unknown issue. */
  statusHistory(n: number): StoredStatusChange[] | undefined {
    if (!this.hasIssue(n)) return undefined;
    return this.statusRows(n).map(toStatusChange);
  }

  /** A compare-and-set on the issue revision. See the spec's Status write. */
  appendStatus(n: number, write: StatusWrite): StatusWriteResult {
    return this.write(() => {
      if (!this.hasIssue(n)) return { kind: "not-found" };
      const latest = this.db
        .prepare(
          "SELECT id, write_id FROM status_changes WHERE issue = ? ORDER BY id DESC LIMIT 1",
        )
        .get(n) as { id: number; write_id: string } | undefined;
      if (latest && latest.write_id === write.writeId)
        return { kind: "repeated", revision: String(latest.id) };
      // Before the revision: an abandonment changes the revision, and the old
      // run must learn that it lost the issue, not that the issue changed.
      if (write.runner !== undefined) {
        const holder = activeAssignmentOf(this.db, n)?.runner;
        if (holder !== write.runner)
          return {
            kind: "ownership-conflict",
            ...(holder !== undefined ? { runner: holder } : {}),
          };
      }
      const current = latest ? String(latest.id) : "0";
      if (current !== write.ifRevision)
        return { kind: "stale", revision: current };
      return {
        kind: "recorded",
        revision: this.insertStatus(
          n,
          write.writeId,
          write.change,
          write.runner,
        ),
      };
    });
  }

  /**
   * Issue selection: assigns the oldest eligible issue to the runner and
   * appends `inProgress`, unless the runner is at capacity.
   */
  nextAssignment(input: {
    runner: string;
    mode: AssignmentMode;
  }): NextAssignmentResult {
    return this.write(() => {
      if (countActive(this.db, input.runner) >= this.maxAssignmentsPerRunner)
        return { kind: "at-capacity" };
      for (const n of selectableIssues(this.db, this.repository)) {
        if (!this.issue(n)) continue;
        const at = this.now().toISOString();
        const assignment = insertAssignment(this.db, {
          ...input,
          issue: n,
          at,
        });
        this.insertStatus(
          n,
          `assign:${assignment.id}`,
          { status: "inProgress" },
          input.runner,
        );
        return { kind: "assigned", assignment, issue: this.issue(n)! };
      }
      return { kind: "none" };
    });
  }

  /**
   * Active assignments with their issue's title, latest status, and state.
   * It reads only those columns, not the whole issue copy. An assignment
   * without an issue row shows status `untriaged`, so it never looks
   * runnable.
   */
  assignments(filter: { runner?: string } = {}): AssignmentRow[] {
    const issueOf = this.db.prepare(
      "SELECT title, state FROM issues WHERE number = ?",
    );
    const lastOf = this.db.prepare(
      "SELECT status FROM status_changes WHERE issue = ? ORDER BY id DESC LIMIT 1",
    );
    return activeAssignments(this.db, filter.runner).map((assignment) => {
      const issue = issueOf.get(assignment.issue) as
        | { title: string; state: string }
        | undefined;
      const last = lastOf.get(assignment.issue) as
        | { status: WorkflowStatus }
        | undefined;
      return {
        ...assignment,
        title: issue?.title ?? "",
        status: issue ? (last?.status ?? "untriaged") : "untriaged",
        issueState: issue?.state === "closed" ? "closed" : "open",
      };
    });
  }

  /** One assignment in any state. A read only. */
  assignment(id: string): Assignment | undefined {
    return readAssignment(this.db, id);
  }

  completeAssignment(input: { id: string; runner: string }): AssignmentResult {
    return this.write(() => {
      const found = readAssignment(this.db, input.id);
      if (!found) return { kind: "not-found" };
      if (found.runner !== input.runner)
        return { kind: "ownership-conflict", runner: found.runner };
      if (found.state === "abandoned")
        return { kind: "lifecycle-conflict", state: found.state };
      if (found.state === "completed")
        return { kind: "ok", assignment: found, changed: false };
      const at = this.now().toISOString();
      return {
        kind: "ok",
        assignment: markCompleted(this.db, input.id, at),
        changed: true,
      };
    });
  }

  /** An operator abandonment: appends `ready` with the reason. */
  abandonAssignment(input: {
    id: string;
    requester: string;
    reason: string;
  }): AssignmentResult {
    return this.write(() => this.abandon(input));
  }

  /**
   * A runner hands its assignment back. Stores the fresh issue copy, then
   * abandons the assignment and appends `ready` with the runner's name.
   */
  handBack(input: {
    id: string;
    runner: string;
    reason: string;
    issue: Issue;
    dependencies?: DependencyRead;
  }): AssignmentResult {
    return this.write(() => {
      const found = readAssignment(this.db, input.id);
      if (!found) return { kind: "not-found" };
      if (found.state === "abandoned")
        return { kind: "ok", assignment: found, changed: false };
      if (found.state === "completed")
        return { kind: "lifecycle-conflict", state: found.state };
      if (found.runner !== input.runner)
        return { kind: "ownership-conflict", runner: found.runner };
      // Every check is done before the first write of the transaction.
      if (found.issue !== input.issue.number)
        throw new Error(
          `A hand-back of issue #${found.issue} got a copy of issue #${input.issue.number}.`,
        );
      this.storeIssueCopy(input.issue, input.dependencies);
      return this.abandon({
        id: input.id,
        requester: input.runner,
        reason: input.reason,
        runner: input.runner,
      });
    });
  }

  pauseAssignment(input: { id: string; requester: string }): AssignmentResult {
    return this.write(() => this.pause(input.id, true));
  }

  resumeAssignment(input: { id: string; requester: string }): AssignmentResult {
    return this.write(() => this.pause(input.id, false));
  }

  triageDue(): boolean {
    const row = this.db
      .prepare("SELECT due FROM triage_lock WHERE id = 1")
      .get() as { due: number } | undefined;
    return row?.due === 1;
  }

  setTriageDue(): void {
    this.write(() => {
      this.db.exec("UPDATE triage_lock SET due = 1 WHERE id = 1");
    });
  }

  /** Takes the triage lock, or extends the lease of the same lock ID. */
  takeTriageLock(input: {
    lockId: string;
    holder: string;
    requireDue: boolean;
  }): TakeTriageLockResult {
    return this.write(() => takeTriageLock(this.db, this.lockContext(), input));
  }

  renewTriageLock(input: { lockId: string }): RenewTriageLockResult {
    return this.write(() =>
      renewTriageLock(this.db, this.lockContext(), input),
    );
  }

  /** Releases the lock; an unfinished release makes triage due again. */
  releaseTriageLock(input: {
    lockId: string;
    finished: boolean;
  }): ReleaseTriageLockResult {
    return this.write(() =>
      releaseTriageLock(this.db, this.lockContext(), input),
    );
  }

  /** Releases the lock whoever holds it, and makes triage due. */
  forceReleaseTriageLock(): ForceReleaseTriageLockResult {
    return this.write(() =>
      forceReleaseTriageLock(this.db, this.lockContext()),
    );
  }

  /** The current holder, or undefined when the lock is free or its lease ended. */
  triageLock(): TriageLockState | undefined {
    return readTriageLock(this.db, this.now());
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.db.close();
  }

  private abandon(input: {
    id: string;
    requester: string;
    reason: string;
    runner?: string;
  }): AssignmentResult {
    const found = readAssignment(this.db, input.id);
    if (!found) return { kind: "not-found" };
    if (found.state === "abandoned")
      return { kind: "ok", assignment: found, changed: false };
    if (found.state === "completed")
      return { kind: "lifecycle-conflict", state: found.state };
    const assignment = markAbandoned(this.db, {
      id: input.id,
      at: this.now().toISOString(),
      by: input.requester,
      reason: input.reason,
    });
    this.insertStatus(
      found.issue,
      `abandon:${found.id}`,
      { status: "ready", summary: input.reason },
      input.runner,
    );
    return { kind: "ok", assignment, changed: true };
  }

  private pause(id: string, paused: boolean): AssignmentResult {
    const found = readAssignment(this.db, id);
    if (!found) return { kind: "not-found" };
    if (found.state !== "active")
      return { kind: "lifecycle-conflict", state: found.state };
    if (found.paused === paused)
      return { kind: "ok", assignment: found, changed: false };
    const at = this.now().toISOString();
    return {
      kind: "ok",
      assignment: setPaused(this.db, { id, paused, at }),
      changed: true,
    };
  }

  /** Appends one status change without checks. Returns its revision. */
  private insertStatus(
    n: number,
    writeId: string,
    change: Omit<StatusChange, "at">,
    runner: string | undefined,
  ): string {
    const result = this.db
      .prepare(
        `INSERT INTO status_changes
          (issue, write_id, at, status, run_id, summary, cost, warnings, question_url, runner)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        n,
        writeId,
        this.now().toISOString(),
        change.status,
        change.runId ?? null,
        change.summary ?? null,
        change.cost ?? null,
        change.warnings !== undefined ? JSON.stringify(change.warnings) : null,
        change.questionUrl ?? null,
        runner ?? null,
      );
    return String(result.lastInsertRowid);
  }

  /** Stores one issue, its comments, and its links. Call inside `write`. */
  private storeIssueCopy(issue: Issue, dependencies?: DependencyRead): void {
    this.upsertIssue(issue, this.now().toISOString());
    this.db.prepare("DELETE FROM comments WHERE issue = ?").run(issue.number);
    for (const comment of issue.comments)
      if (comment.url)
        this.upsertComment({
          ...comment,
          issue: issue.number,
          url: comment.url,
        });
    if (dependencies !== undefined)
      this.setDependencies(issue.number, dependencies);
  }

  private lockContext(): LockContext {
    return { now: this.now(), leaseMs: this.triageLeaseMs };
  }

  private write<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* Keep the first error. */
      }
      throw error;
    }
  }

  private meta(key: string): string | undefined {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
      .run(key, value);
  }

  private hasIssue(n: number): boolean {
    return (
      this.db
        .prepare("SELECT 1 AS found FROM issues WHERE number = ?")
        .get(n) !== undefined
    );
  }

  private issueRows(): IssueRow[] {
    return this.db
      .prepare(`SELECT ${ISSUE_COLUMNS} FROM issues ORDER BY number`)
      .all() as IssueRow[];
  }

  private statusRows(n: number): StatusRow[] {
    return this.db
      .prepare(
        `SELECT id, write_id, at, status, run_id, summary, cost, warnings, question_url, runner
         FROM status_changes WHERE issue = ? ORDER BY id`,
      )
      .all(n) as StatusRow[];
  }

  private parseIssue(row: IssueRow): Issue | undefined {
    const comments = (
      this.db
        .prepare(
          "SELECT url, issue, author, body, created_at FROM comments WHERE issue = ? ORDER BY created_at, rowid",
        )
        .all(row.number) as CommentRow[]
    ).map(
      (comment): IssueComment => ({
        author: comment.author,
        body: comment.body,
        createdAt: comment.created_at,
        url: comment.url,
      }),
    );
    const value = {
      number: row.number,
      title: row.title,
      body: row.body,
      labels: parseJson(row.labels),
      state: row.state,
      url: row.url,
      author: row.author,
      createdAt: row.created_at,
      comments,
    };
    return isIssue(value, row.number) ? value : undefined;
  }

  private stored(issue: Issue, row: IssueRow): StoredIssue {
    const changes = this.statusRows(issue.number);
    const last = changes.at(-1);
    return {
      ...issue,
      status: last ? (last.status as WorkflowStatus) : "untriaged",
      ...(last ? { statusSince: last.at } : {}),
      revision: last ? String(last.id) : "0",
      questionUrls: changes.flatMap((change) =>
        change.question_url !== null ? [change.question_url] : [],
      ),
      dependencies: this.dependenciesOf(issue.number, row.dependency_state),
    };
  }

  private dependenciesOf(
    n: number,
    state: string,
  ): StoredIssue["dependencies"] {
    if (state === "unreadable") return "unreadable";
    if (state !== "read") return "unknown";
    return (
      this.db
        .prepare(
          "SELECT repository, number, state FROM dependencies WHERE issue = ? ORDER BY rowid",
        )
        .all(n) as { repository: string; number: number; state: string }[]
    ).map((dependency) => ({
      repository: dependency.repository,
      number: dependency.number,
      state: dependency.state === "closed" ? "closed" : "open",
    }));
  }

  /** Inserts or updates one issue row. True when it is new or different. */
  private upsertIssue(issue: Issue, downloadedAt: string): boolean {
    const labels = JSON.stringify(issue.labels);
    const existing = this.db
      .prepare(`SELECT ${ISSUE_COLUMNS} FROM issues WHERE number = ?`)
      .get(issue.number) as IssueRow | undefined;
    const different =
      !existing ||
      existing.title !== issue.title ||
      existing.body !== issue.body ||
      existing.labels !== labels ||
      existing.state !== issue.state ||
      existing.url !== issue.url ||
      existing.author !== issue.author ||
      existing.created_at !== issue.createdAt;
    const values: SQLInputValue[] = [
      issue.number,
      issue.title,
      issue.body,
      labels,
      issue.state,
      issue.url,
      issue.author,
      issue.createdAt,
      downloadedAt,
    ];
    this.db
      .prepare(
        `INSERT INTO issues (number, title, body, labels, state, url, author, created_at, downloaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (number) DO UPDATE SET
           title = excluded.title, body = excluded.body, labels = excluded.labels,
           state = excluded.state, url = excluded.url, author = excluded.author,
           created_at = excluded.created_at, downloaded_at = excluded.downloaded_at`,
      )
      .run(...values);
    return different;
  }

  /** Inserts or updates one comment. True when it is new or different. */
  private upsertComment(comment: SyncedComment): boolean {
    const existing = this.db
      .prepare(
        "SELECT url, issue, author, body, created_at FROM comments WHERE url = ?",
      )
      .get(comment.url) as CommentRow | undefined;
    if (
      existing &&
      existing.issue === comment.issue &&
      existing.author === comment.author &&
      existing.body === comment.body &&
      existing.created_at === comment.createdAt
    )
      return false;
    this.db
      .prepare(
        "INSERT OR REPLACE INTO comments (url, issue, author, body, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        comment.url,
        comment.issue,
        comment.author,
        comment.body,
        comment.createdAt,
      );
    return true;
  }

  private setDependencies(n: number, read: DependencyRead): void {
    if (!this.hasIssue(n)) return;
    this.db.prepare("DELETE FROM dependencies WHERE issue = ?").run(n);
    if (read !== "unreadable")
      for (const dependency of read)
        this.db
          .prepare(
            "INSERT OR REPLACE INTO dependencies (issue, repository, number, state) VALUES (?, ?, ?, ?)",
          )
          .run(n, dependency.repository, dependency.number, dependency.state);
    this.db
      .prepare(
        "UPDATE issues SET dependency_state = ?, dependencies_read_at = ? WHERE number = ?",
      )
      .run(
        read === "unreadable" ? "unreadable" : "read",
        this.now().toISOString(),
        n,
      );
  }

  /** Removes an issue row, its comments, and its links. Status history stays. */
  private removeIssue(n: number): void {
    this.db.prepare("DELETE FROM issues WHERE number = ?").run(n);
    this.db.prepare("DELETE FROM comments WHERE issue = ?").run(n);
    this.db.prepare("DELETE FROM dependencies WHERE issue = ?").run(n);
  }
}

function toStatusChange(row: StatusRow): StoredStatusChange {
  const warnings = row.warnings !== null ? parseJson(row.warnings) : undefined;
  return {
    at: row.at,
    status: row.status as WorkflowStatus,
    ...(row.run_id !== null ? { runId: row.run_id } : {}),
    ...(row.summary !== null ? { summary: row.summary } : {}),
    ...(row.cost !== null ? { cost: row.cost } : {}),
    ...(Array.isArray(warnings) &&
    warnings.every((warning) => typeof warning === "string")
      ? { warnings: warnings as string[] }
      : {}),
    ...(row.question_url !== null ? { questionUrl: row.question_url } : {}),
    revision: String(row.id),
    writeId: row.write_id,
    ...(row.runner !== null ? { runner: row.runner } : {}),
  };
}

/** Applies known forward migrations and checks the repository key. */
function migrate(db: DatabaseSync, repository: string): number {
  db.exec("BEGIN IMMEDIATE");
  try {
    const hasVersion = db
      .prepare(
        "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'",
      )
      .get();
    if (!hasVersion) {
      db.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
      db.exec("INSERT INTO schema_version (version) VALUES (0)");
    }
    const { version } = db
      .prepare("SELECT version FROM schema_version")
      .get() as { version: number };
    if (version > SCHEMA_VERSION)
      throw new ControlPlaneStoreError(
        "unknown-schema",
        `The control-plane database has schema version ${version}, but this Patchmill knows only up to ${SCHEMA_VERSION}. Use a newer Patchmill.`,
      );
    for (let next = version; next < SCHEMA_VERSION; next++)
      db.exec(MIGRATIONS[next]!);
    db.prepare("UPDATE schema_version SET version = ?").run(SCHEMA_VERSION);
    const stored = db
      .prepare("SELECT value FROM meta WHERE key = 'repository'")
      .get() as { value: string } | undefined;
    if (!stored)
      db.prepare("INSERT INTO meta (key, value) VALUES ('repository', ?)").run(
        repository,
      );
    else if (stored.value !== repository)
      throw new ControlPlaneStoreError(
        "other-repository",
        `The control-plane database belongs to ${stored.value}, not ${repository}. Use another --db path.`,
      );
    db.exec("COMMIT");
    return SCHEMA_VERSION;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* Keep the first error. */
    }
    throw error;
  }
}
