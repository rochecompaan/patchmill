import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { EventLedgerError } from "./types.ts";

/** The database schema version that this Patchmill reads and writes. */
export const LEDGER_SCHEMA_VERSION = 1;

/** How long the open and the reads wait for a SQLite lock. */
export const BUSY_TIMEOUT_MS = 5000;

const SCHEMA = `
CREATE TABLE meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ledger_id TEXT NOT NULL
);
CREATE TABLE events (
  position INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  runner_name TEXT NOT NULL,
  runner_instance_id TEXT NOT NULL,
  issue INTEGER,
  run_attempt_id TEXT,
  correlation_id TEXT,
  causation_id TEXT,
  payload TEXT NOT NULL
);
CREATE INDEX events_type ON events (type, position);
`;

/** SQLite result codes that mean the file is damaged or not a database. */
const DAMAGE_CODES = new Set([11, 26]); // SQLITE_CORRUPT, SQLITE_NOTADB

export function isDamage(error: unknown): boolean {
  const code = (error as { errcode?: unknown }).errcode;
  return typeof code === "number" && DAMAGE_CODES.has(code & 0xff);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function removeQuietly(path: string): Promise<void> {
  await fs.rm(path, { force: true }).catch(() => {});
}

/**
 * Creates a ledger at `path` when nothing is there. The database is built in
 * a temporary file and then linked to `path`, so a crash never leaves a
 * half-built ledger at `path`. Returns the new ledger ID, or undefined when
 * another file was already there.
 */
export async function createLedgerIfMissing(
  path: string,
): Promise<string | undefined> {
  if (await exists(path)) return undefined;
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const ledgerId = randomUUID();
  try {
    await fs.writeFile(temporary, "", { flag: "wx", mode: 0o600 });
    const db = new DatabaseSync(temporary);
    try {
      // Build in rollback mode, so the commit lands in the main file, which
      // is the only file that is linked. The WAL switch after the commit
      // changes only the header, through the rollback journal.
      db.exec("PRAGMA synchronous = FULL");
      db.exec("BEGIN IMMEDIATE");
      db.exec(SCHEMA);
      db.prepare("INSERT INTO meta (id, ledger_id) VALUES (1, ?)").run(
        ledgerId,
      );
      db.exec(`PRAGMA user_version = ${LEDGER_SCHEMA_VERSION}`);
      db.exec("COMMIT");
      switchToWal(db);
    } finally {
      db.close();
    }
    try {
      await fs.link(temporary, path);
    } catch (error) {
      // Another process created the ledger first; use that one.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
      throw error;
    }
    return ledgerId;
  } finally {
    await removeQuietly(temporary);
    await removeQuietly(`${temporary}-journal`);
  }
}

const WAL_SWITCH_ATTEMPTS = 10;

/** A WAL switch that met a busy file; the open tries again. */
class SwitchBusy extends Error {
  readonly failure: Error;
  constructor(failure: Error) {
    super(failure.message, { cause: failure });
    this.failure = failure;
  }
}

/** True when SQLite reports `SQLITE_BUSY`. */
export function isBusy(error: unknown): boolean {
  const code = (error as { errcode?: unknown }).errcode;
  return typeof code === "number" && (code & 0xff) === 5; // SQLITE_BUSY
}

function switchToWal(db: DatabaseSync): void {
  const mode = db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
  if (mode !== "wal")
    throw new Error(`SQLite did not switch to WAL mode (${String(mode)})`);
}

/** The columns that this backend reads and writes, per table. */
const COLUMNS: Record<string, readonly string[]> = {
  meta: ["id", "ledger_id"],
  events: [
    "position",
    "event_id",
    "idempotency_key",
    "type",
    "schema_version",
    "occurred_at",
    "recorded_at",
    "runner_name",
    "runner_instance_id",
    "issue",
    "run_attempt_id",
    "correlation_id",
    "causation_id",
    "payload",
  ],
};

/** The single-column unique constraints that appends rely on. */
const UNIQUE_EVENT_COLUMNS = ["event_id", "idempotency_key"];

/** Why the tables do not have the version 1 schema, or undefined. */
function schemaProblem(db: DatabaseSync): string | undefined {
  const tableInfo = db.prepare(
    "SELECT name, type, pk FROM pragma_table_info(?)",
  );
  let events: Record<string, unknown>[] = [];
  for (const [table, expected] of Object.entries(COLUMNS)) {
    const columns = tableInfo.all(table);
    if (columns.length === 0) return `the file has no ${table} table`;
    const names = new Set(columns.map((column) => column.name));
    const missing = expected.filter((name) => !names.has(name));
    if (missing.length)
      return `the ${table} table has no ${missing.join(", ")} column`;
    if (table === "events") events = columns;
  }
  // `position` alone must be the key, so that positions are unique.
  const keys = events.filter((column) => Number(column.pk) > 0);
  if (
    keys.length !== 1 ||
    keys[0]!.name !== "position" ||
    String(keys[0]!.type).toUpperCase() !== "INTEGER"
  )
    return "the events position is not the integer primary key";
  // A partial index does not make every row unique.
  const indexColumns = db.prepare("SELECT name FROM pragma_index_info(?)");
  const unique = new Set<string>();
  for (const index of db
    .prepare('SELECT name, "unique", partial FROM pragma_index_list(?)')
    .all("events")) {
    if (index.unique !== 1 || index.partial !== 0) continue;
    const columns = indexColumns.all(String(index.name));
    if (columns.length === 1) unique.add(String(columns[0]!.name));
  }
  const notUnique = UNIQUE_EVENT_COLUMNS.filter((name) => !unique.has(name));
  if (notUnique.length)
    return `the events ${notUnique.join(", ")} column is not unique`;
  return undefined;
}

/**
 * Opens an existing ledger and checks it before anything writes: the SQLite
 * integrity check, then the schema version, then the tables and the ledger
 * ID. A damaged or foreign file gives an `EventLedgerError` with `path`. An
 * operational failure, such as a missing permission, gives a plain error, so
 * that nobody moves a valid ledger aside because of it.
 */
export async function openCheckedLedger(path: string): Promise<{
  db: DatabaseSync;
  ledgerId: string;
}> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return openCheckedOnce(path);
    } catch (error) {
      if (!(error instanceof SwitchBusy)) throw error;
      if (attempt >= WAL_SWITCH_ATTEMPTS) throw error.failure;
      await delay(10 * attempt);
    }
  }
}

function openCheckedOnce(path: string): {
  db: DatabaseSync;
  ledgerId: string;
} {
  const fail = (
    code: "corrupt" | "unsupported-ledger",
    reason: string,
    cause?: unknown,
  ) =>
    new EventLedgerError(code, reason, {
      path,
      ...(cause === undefined ? {} : { cause }),
    });
  const sqliteFailure = (error: unknown) =>
    isDamage(error)
      ? fail("corrupt", `SQLite reports damage (${errorText(error)})`, error)
      : new Error(`Cannot open the Event ledger ${path}: ${errorText(error)}`, {
          cause: error,
        });
  // `mode=rw` never creates a file, also not at the end of a dangling link.
  const url = pathToFileURL(path);
  url.searchParams.set("mode", "rw");
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(url);
  } catch (error) {
    throw sqliteFailure(error);
  }
  try {
    let ledgerId: string;
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      const checks = db.prepare("PRAGMA quick_check").all();
      const first = checks[0]?.quick_check;
      if (checks.length !== 1 || first !== "ok")
        throw fail(
          "corrupt",
          `the SQLite integrity check failed (${String(first)})`,
        );
      const version = Number(
        db.prepare("PRAGMA user_version").get()?.user_version,
      );
      if (version > LEDGER_SCHEMA_VERSION)
        throw fail(
          "unsupported-ledger",
          `the ledger schema version ${version} is newer than version ${LEDGER_SCHEMA_VERSION}`,
        );
      if (version !== LEDGER_SCHEMA_VERSION)
        throw fail("corrupt", "the file has no Event ledger schema");
      const problem = schemaProblem(db);
      if (problem) throw fail("corrupt", problem);
      const row = db.prepare("SELECT ledger_id FROM meta WHERE id = 1").get();
      if (typeof row?.ledger_id !== "string" || row.ledger_id.length === 0)
        throw fail("corrupt", "the file has no ledger ID");
      ledgerId = row.ledger_id;
    } catch (error) {
      if (error instanceof EventLedgerError) throw error;
      throw sqliteFailure(error);
    }
    // Checks passed; the settings below keep all stored data.
    try {
      db.exec("PRAGMA synchronous = FULL");
      if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal")
        switchToWal(db);
    } catch (error) {
      // Another handle can hold the file while it switches it to WAL.
      if (isBusy(error)) throw new SwitchBusy(sqliteFailure(error));
      throw sqliteFailure(error);
    }
    return { db, ledgerId };
  } catch (error) {
    db.close();
    throw error;
  }
}
