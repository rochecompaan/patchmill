/** Forward migrations of the control-plane database, in order. */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE issues (
    number INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    labels TEXT NOT NULL,
    state TEXT NOT NULL,
    url TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL,
    downloaded_at TEXT NOT NULL,
    dependency_state TEXT NOT NULL DEFAULT 'unknown',
    dependencies_read_at TEXT
  );
  CREATE TABLE comments (
    url TEXT PRIMARY KEY,
    issue INTEGER NOT NULL,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX comments_by_issue ON comments (issue, created_at);
  CREATE TABLE dependencies (
    issue INTEGER NOT NULL,
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    state TEXT NOT NULL,
    PRIMARY KEY (issue, repository, number)
  );
  CREATE TABLE pull_requests (
    number INTEGER PRIMARY KEY,
    data TEXT NOT NULL
  );
  CREATE TABLE status_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    issue INTEGER NOT NULL,
    write_id TEXT NOT NULL,
    at TEXT NOT NULL,
    status TEXT NOT NULL,
    run_id TEXT,
    summary TEXT,
    cost TEXT,
    warnings TEXT,
    question_url TEXT,
    runner TEXT
  );
  CREATE INDEX status_changes_by_issue ON status_changes (issue, id);
  CREATE TABLE triage_lock (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    due INTEGER NOT NULL
  );
  INSERT INTO triage_lock (id, due) VALUES (1, 0);
  `,
  `
  ALTER TABLE triage_lock ADD COLUMN lock_id TEXT;
  ALTER TABLE triage_lock ADD COLUMN holder TEXT;
  ALTER TABLE triage_lock ADD COLUMN taken_at TEXT;
  ALTER TABLE triage_lock ADD COLUMN lease_ends_at TEXT;
  `,
  `
  CREATE TABLE assignments (
    id TEXT PRIMARY KEY,
    issue INTEGER NOT NULL,
    runner TEXT NOT NULL,
    state TEXT NOT NULL,
    mode TEXT NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    abandoned_at TEXT,
    abandoned_by TEXT,
    abandon_reason TEXT
  );
  CREATE UNIQUE INDEX one_active_assignment
    ON assignments (issue) WHERE state = 'active';
  CREATE INDEX assignments_by_runner ON assignments (runner, state, created_at);
  CREATE INDEX assignments_by_issue ON assignments (issue, state);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;
