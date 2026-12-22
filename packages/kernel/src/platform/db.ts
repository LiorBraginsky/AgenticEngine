import { Database } from "bun:sqlite";

export type { Database, Statement } from "bun:sqlite";

export type DbOptions = ConstructorParameters<typeof Database>[1];

export function openDb(path: string, options?: DbOptions): Database {
  const db = options === undefined ? new Database(path) : new Database(path, options);
  db.exec("PRAGMA journal_mode = WAL;");
  return db;
}
