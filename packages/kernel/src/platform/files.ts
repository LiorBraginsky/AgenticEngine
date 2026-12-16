import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";

/**
 * The door to plain files for the small JSON stores (settings, projects, connectors, notes) and
 * other read-a-file callers. Each door is one thin step with the exact effects the stores had
 * before; the order of the steps and which errors are caught stay with the caller.
 */

/** Whether anything is at `path` (false on any error, like `existsSync`). */
export function pathExists(path: string): boolean {
  return existsSync(path);
}

/** The file's text as UTF-8. Throws the file system's own error (ENOENT, EACCES, EISDIR, ...). */
export function readText(path: string): string {
  return readFileSync(path, "utf8");
}

/** Whether `path` is a folder, following links; false when nothing can be read there. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Creates `path` and its missing parents. Without `mode` new folders get the umask default.
 * `enforceMode` also sets `mode` on `path` itself when it already existed (mkdir leaves it alone).
 */
export function ensureDir(path: string, opts?: { mode: number; enforceMode?: boolean }): void {
  if (opts === undefined) {
    mkdirSync(path, { recursive: true });
    return;
  }
  mkdirSync(path, { recursive: true, mode: opts.mode });
  if (opts.enforceMode === true) chmodSync(path, opts.mode);
}

/** Renames `from` to `to` (same file system), replacing `to`. Throws on failure. */
export function moveFile(from: string, to: string): void {
  renameSync(from, to);
}

/**
 * Writes `data` to a temp file next to `path`, sets `mode` on it (the create mode alone does not
 * reach a temp file that already existed), then renames it over `path`, so a reader sees the old
 * or the new file and never half of one. The temp file is `<path>.tmp` (`temp: "fixed"`) or
 * `<path>.tmp-<pid>-<uuid>` (`temp: "unique"`, for writers that may overlap). No fsync. Errors
 * propagate; a temp file left by a failed step is not removed.
 */
export function writeFileAtomic(path: string, data: string, opts: { mode: number; temp: "fixed" | "unique" }): void {
  const tmp = opts.temp === "fixed" ? `${path}.tmp` : `${path}.tmp-${process.pid}-${crypto.randomUUID()}`;
  writeFileSync(tmp, data, { mode: opts.mode });
  chmodSync(tmp, opts.mode);
  renameSync(tmp, path);
}
