import { Database } from "bun:sqlite";

export type { Database, Statement } from "bun:sqlite";

/** The constructor's second argument (open flags or `{ readonly, create, readwrite, strict, safeIntegers }`). */
export type DbOptions = ConstructorParameters<typeof Database>[1];

/**
 * The one door to the database file: opens the SQLite file at `path` (or `:memory:`) and turns
 * on write-ahead logging, as every store did itself before. Schema, transactions and the file's
 * location stay with the caller.
 */
export function openDb(path: string, options?: DbOptions): Database {
  const db = options === undefined ? new Database(path) : new Database(path, options);
  db.exec("PRAGMA journal_mode = WAL;");
  return db;
}
