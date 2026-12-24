import "./test-isolation-guard.js";
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathEntry, realPath, type PathEntry } from "./files.js";

export type UserFile = { bytes: Uint8Array; mode: number } | { problem: "missing" | "not_a_file" | "too_large" | "moved" };

export function readUserFile(path: string, maxBytes: number): UserFile {
  const entry = pathEntry(path);
  if (entry === undefined) return { problem: "missing" };
  if (entry.kind !== "file") return { problem: "not_a_file" };
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return { problem: "not_a_file" };
    if (realPath(path) !== path || pathEntry(path)?.ino !== opened.ino) return { problem: "moved" };
    if (opened.size > maxBytes) return { problem: "too_large" };
    const bytes = new Uint8Array(opened.size);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    return { bytes: bytes.subarray(0, length), mode: opened.mode & 0o777 };
  } finally {
    closeSync(fd);
  }
}

export function replaceUserFile(path: string, text: string, mode: number | undefined): boolean {
  const folder = dirname(path);
  let standing = folder;
  while (pathEntry(standing) === undefined && dirname(standing) !== standing) standing = dirname(standing);
  if (realPath(standing) !== standing) return false;
  mkdirSync(folder, { recursive: true });
  const temp = join(folder, `.${basename(path).slice(0, 60)}.${crypto.randomUUID()}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode ?? 0o666);
  let placed = false;
  try {
    const bytes = new TextEncoder().encode(text);
    for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
    if (mode !== undefined) fchmodSync(fd, mode);
    fsyncSync(fd);
    const stands = pathEntry(path)?.kind;
    if (realPath(folder) === folder && pathEntry(temp)?.ino === fstatSync(fd).ino && (stands === undefined || stands === "file")) {
      renameSync(temp, path);
      placed = true;
    }
    return placed;
  } finally {
    closeSync(fd);
    if (!placed) rmSync(temp, { force: true });
  }
}

export function deleteUserFile(path: string): boolean {
  if (realPath(path) !== path || pathEntry(path)?.kind !== "file") return false;
  unlinkSync(path);
  return true;
}

export interface FolderEntry {
  name: string;
  kind: PathEntry["kind"];
  bytes: number;
}

export function listFolder(path: string): FolderEntry[] {
  return readdirSync(path)
    .sort()
    .flatMap((name) => {
      try {
        const s = lstatSync(join(path, name));
        const kind = s.isFile() ? "file" : s.isDirectory() ? "folder" : s.isSymbolicLink() ? "link" : "other";
        return [{ name, kind, bytes: s.size } as const];
      } catch {
        return [];
      }
    });
}
