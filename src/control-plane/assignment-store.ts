import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Assignment,
  AssignmentMode,
  AssignmentState,
} from "./protocol.ts";

/**
 * The result of one assignment action. `changed` is false when the action
 * found the record already in the asked state.
 */
export type AssignmentResult =
  | { kind: "ok"; assignment: Assignment; changed: boolean }
  | { kind: "not-found" }
  | { kind: "ownership-conflict"; runner: string }
  | { kind: "lifecycle-conflict"; state: AssignmentState };

type AssignmentDbRow = {
  id: string;
  issue: number;
  runner: string;
  state: string;
  mode: string;
  paused: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  abandoned_at: string | null;
  abandoned_by: string | null;
  abandon_reason: string | null;
};

const COLUMNS =
  "id, issue, runner, state, mode, paused, created_at, updated_at, completed_at, abandoned_at, abandoned_by, abandon_reason";

function toAssignment(row: AssignmentDbRow): Assignment {
  return {
    id: row.id,
    issue: row.issue,
    runner: row.runner,
    state: row.state as AssignmentState,
    mode: row.mode as AssignmentMode,
    paused: row.paused === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
    ...(row.abandoned_at !== null ? { abandonedAt: row.abandoned_at } : {}),
    ...(row.abandoned_by !== null ? { abandonedBy: row.abandoned_by } : {}),
    ...(row.abandon_reason !== null
      ? { abandonReason: row.abandon_reason }
      : {}),
  };
}

/** The `owner/repo` part of a key `<provider>:<host>/<owner>/<repo>`. */
export function ownerRepo(repositoryKey: string): string {
  const path = repositoryKey.slice(repositoryKey.indexOf(":") + 1);
  return path.split("/").slice(-2).join("/").toLowerCase();
}

/** One assignment in any state. */
export function readAssignment(
  db: DatabaseSync,
  id: string,
): Assignment | undefined {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM assignments WHERE id = ?`)
    .get(id) as AssignmentDbRow | undefined;
  return row && toAssignment(row);
}

/** The issue's active assignment, if any. */
export function activeAssignmentOf(
  db: DatabaseSync,
  issue: number,
): Assignment | undefined {
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM assignments WHERE issue = ? AND state = 'active'`,
    )
    .get(issue) as AssignmentDbRow | undefined;
  return row && toAssignment(row);
}

/** Active assignments, by runner, then creation time. */
export function activeAssignments(
  db: DatabaseSync,
  runner?: string,
): Assignment[] {
  const rows = (
    runner === undefined
      ? db
          .prepare(
            `SELECT ${COLUMNS} FROM assignments WHERE state = 'active'
             ORDER BY runner, created_at, rowid`,
          )
          .all()
      : db
          .prepare(
            `SELECT ${COLUMNS} FROM assignments WHERE state = 'active' AND runner = ?
             ORDER BY created_at, rowid`,
          )
          .all(runner)
  ) as AssignmentDbRow[];
  return rows.map(toAssignment);
}

/** Active assignments of one runner in every mode and pause state. */
export function countActive(db: DatabaseSync, runner: string): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM assignments WHERE runner = ? AND state = 'active'",
    )
    .get(runner) as { n: number };
  return row.n;
}

/**
 * Open issues that Issue selection may assign, oldest first: status `ready`,
 * no active or completed assignment, dependencies read, and every dependency
 * closed and in this repository.
 */
export function selectableIssues(
  db: DatabaseSync,
  repository: string,
): number[] {
  return (
    db
      .prepare(
        `SELECT i.number AS number FROM issues i
         WHERE i.state = 'open'
           AND i.dependency_state = 'read'
           AND (SELECT s.status FROM status_changes s WHERE s.issue = i.number
                ORDER BY s.id DESC LIMIT 1) = 'ready'
           AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.issue = i.number
                AND a.state IN ('active', 'completed'))
           AND NOT EXISTS (SELECT 1 FROM dependencies d WHERE d.issue = i.number
                AND (d.state != 'closed' OR lower(d.repository) != ?))
         ORDER BY i.created_at, i.number`,
      )
      .all(ownerRepo(repository)) as { number: number }[]
  ).map((row) => row.number);
}

export function insertAssignment(
  db: DatabaseSync,
  input: { issue: number; runner: string; mode: AssignmentMode; at: string },
): Assignment {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO assignments (id, issue, runner, state, mode, paused, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, 0, ?, ?)`,
  ).run(id, input.issue, input.runner, input.mode, input.at, input.at);
  return readAssignment(db, id)!;
}

export function markCompleted(
  db: DatabaseSync,
  id: string,
  at: string,
): Assignment {
  db.prepare(
    "UPDATE assignments SET state = 'completed', completed_at = ?, updated_at = ? WHERE id = ?",
  ).run(at, at, id);
  return readAssignment(db, id)!;
}

export function markAbandoned(
  db: DatabaseSync,
  input: { id: string; at: string; by: string; reason: string },
): Assignment {
  db.prepare(
    `UPDATE assignments SET state = 'abandoned', abandoned_at = ?, abandoned_by = ?,
       abandon_reason = ?, updated_at = ? WHERE id = ?`,
  ).run(input.at, input.by, input.reason, input.at, input.id);
  return readAssignment(db, input.id)!;
}

export function setPaused(
  db: DatabaseSync,
  input: { id: string; paused: boolean; at: string },
): Assignment {
  db.prepare(
    "UPDATE assignments SET paused = ?, updated_at = ? WHERE id = ?",
  ).run(input.paused ? 1 : 0, input.at, input.id);
  return readAssignment(db, input.id)!;
}
