import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";

export function pathExists(path: string): boolean {
  return existsSync(path);
}

export function readText(path: string): string {
  return readFileSync(path, "utf8");
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

export interface PathEntry {
  kind: "file" | "folder" | "link" | "other";
  ino: number;
}

export function pathEntry(path: string): PathEntry | undefined {
  try {
    const s = lstatSync(path);
    return { kind: s.isFile() ? "file" : s.isDirectory() ? "folder" : s.isSymbolicLink() ? "link" : "other", ino: s.ino };
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

export function ensureDir(path: string, opts?: { mode: number; enforceMode?: boolean }): void {
  if (opts === undefined) {
    mkdirSync(path, { recursive: true });
    return;
  }
  mkdirSync(path, { recursive: true, mode: opts.mode });
  if (opts.enforceMode === true) chmodSync(path, opts.mode);
}

export function moveFile(from: string, to: string): void {
  renameSync(from, to);
}

export function removeFolder(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export function writeFileAtomic(path: string, data: string, opts: { mode: number; temp: "fixed" | "unique" }): void {
  const tmp = opts.temp === "fixed" ? `${path}.tmp` : `${path}.tmp-${process.pid}-${crypto.randomUUID()}`;
  writeFileSync(tmp, data, { mode: opts.mode });
  chmodSync(tmp, opts.mode);
  renameSync(tmp, path);
}
