import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export { realPath } from "./real-path.js";

export function pathExists(path: string): boolean {
  return existsSync(path);
}

export function readText(path: string): string {
  return readFileSync(path, "utf8");
}

export function readTextAsync(path: string): Promise<string> {
  return readFile(path, "utf8");
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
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
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    const moved = `${path}.gone-${crypto.randomUUID()}`;
    renameSync(path, moved);
    openFolders(moved);
    rmSync(moved, { recursive: true, force: true });
  }
}

function openFolders(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) openFolders(join(path, name));
}

export function writeFileAtomic(path: string, data: string, opts: { mode: number; temp: "fixed" | "unique" }): void {
  const tmp = opts.temp === "fixed" ? `${path}.tmp` : `${path}.tmp-${process.pid}-${crypto.randomUUID()}`;
  writeFileSync(tmp, data, { mode: opts.mode });
  chmodSync(tmp, opts.mode);
  renameSync(tmp, path);
}
