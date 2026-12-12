import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EventLedgerError } from "./types.ts";

/** The database schema version that this Patchmill reads and writes. */
export const LEDGER_SCHEMA_VERSION = 1;

const BUSY_TIMEOUT_MS = 5000;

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
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("BEGIN IMMEDIATE");
      db.exec(SCHEMA);
      db.prepare("INSERT INTO meta (id, ledger_id) VALUES (1, ?)").run(
        ledgerId,
      );
      db.exec(`PRAGMA user_version = ${LEDGER_SCHEMA_VERSION}`);
      db.exec("COMMIT");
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
    await removeQuietly(`${temporary}-wal`);
    await removeQuietly(`${temporary}-shm`);
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return (
    db
      .prepare(
        "SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?",
      )
      .get(name) !== undefined
  );
}

/**
 * Opens an existing ledger and checks it before anything writes: the SQLite
 * integrity check, then the schema version, then the ledger ID. Every failure
 * is an `EventLedgerError` with `path`.
 */
export function openCheckedLedger(path: string): {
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
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
  } catch (error) {
    throw fail("corrupt", `cannot open the file (${errorText(error)})`, error);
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
      if (!tableExists(db, "meta") || !tableExists(db, "events"))
        throw fail("corrupt", "the file has no Event ledger tables");
      const row = db.prepare("SELECT ledger_id FROM meta WHERE id = 1").get();
      if (typeof row?.ledger_id !== "string" || row.ledger_id.length === 0)
        throw fail("corrupt", "the file has no ledger ID");
      ledgerId = row.ledger_id;
    } catch (error) {
      if (error instanceof EventLedgerError) throw error;
      throw fail(
        "corrupt",
        `SQLite reports damage (${errorText(error)})`,
        error,
      );
    }
    // Checks passed; the settings below do not change stored data.
    db.exec("PRAGMA synchronous = FULL");
    return { db, ledgerId };
  } catch (error) {
    db.close();
    throw error;
  }
}
