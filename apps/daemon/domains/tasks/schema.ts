import type { Database } from "@agentic/kernel";

export const DATABASE_FORMAT = 1;

const TASKS_DDL = `
CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  thread_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('working','waiting','done','failed','stopped')),
  reason        TEXT,
  model_ref     TEXT,
  context_chars INTEGER,
  retry_at      INTEGER,
  result        TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  thinking      TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, updated_at);

CREATE TABLE IF NOT EXISTS task_steps (
  task_id    TEXT NOT NULL,
  n          INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('user','model','tool')),
  status     TEXT NOT NULL CHECK (status IN ('queued','waiting','started','done','unknown')),
  name       TEXT,
  call_id    TEXT,
  input      TEXT,
  output     TEXT,
  ask        TEXT,
  ask_hash   TEXT,
  answer     TEXT CHECK (answer IN ('once','task','always','deny')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  model_ref  TEXT,
  created_at INTEGER NOT NULL,
  ended_at   INTEGER,
  PRIMARY KEY (task_id, n)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_steps_one_running
  ON task_steps(task_id) WHERE status = 'started';

CREATE TABLE IF NOT EXISTS grants (
  id         TEXT PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE,
  ino        INTEGER NOT NULL,
  internet   INTEGER NOT NULL DEFAULT 0 CHECK (internet IN (0,1)),
  created_at INTEGER NOT NULL
);
`;

export function databaseFormat(db: Database): number {
  return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function ensureThinkingColumn(db: Database): void {
  const columns = db.query("PRAGMA table_info(tasks)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "thinking")) db.exec("ALTER TABLE tasks ADD COLUMN thinking TEXT");
}

export function prepareTaskTables(db: Database): boolean {
  return db.transaction(() => {
    if (databaseFormat(db) > DATABASE_FORMAT) return false;
    db.exec(TASKS_DDL);
    ensureThinkingColumn(db);
    return true;
  }).immediate();
}
