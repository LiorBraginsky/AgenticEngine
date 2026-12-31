import type { AllowedFolder } from "@agentic/contracts";
import type { Database } from "@agentic/kernel";
import type { Grant } from "./decide.js";
import type { Scope } from "./saved.js";

export function allGrants(db: Database): Grant[] {
  const rows = db.query("SELECT path, ino, internet FROM grants ORDER BY path").all() as { path: string; ino: number; internet: number }[];
  return rows.map((g) => ({ ...g, internet: g.internet === 1 }));
}

export function allowedFolders(db: Database): AllowedFolder[] {
  const rows = db.query("SELECT id, path, internet FROM grants ORDER BY path").all() as { id: string; path: string; internet: number }[];
  return rows.map((g) => ({ ...g, internet: g.internet === 1 }));
}

export function removeGrant(db: Database, id: string): void {
  db.query("DELETE FROM grants WHERE id = ?").run(id);
}

export function grantFolder(db: Database, folder: Scope, now: number): void {
  db.query(
    `INSERT INTO grants (id, path, ino, internet, created_at) VALUES (?, ?, ?, 0, ?)
     ON CONFLICT (path) DO UPDATE SET internet = CASE WHEN ino = excluded.ino THEN internet ELSE 0 END,
       created_at = CASE WHEN ino = excluded.ino THEN created_at ELSE excluded.created_at END, ino = excluded.ino`,
  ).run(crypto.randomUUID(), folder.path, folder.ino, now);
}

export function grantInternet(db: Database, folder: Scope): boolean {
  return db.query("UPDATE grants SET internet = 1 WHERE path = ? AND ino = ? RETURNING id").get(folder.path, folder.ino) !== null;
}
