/**
 * The move kit's only door to git and the file system. Commands are argument arrays, never shell
 * strings.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { posix } from "node:path";

export function git(cwd: string, args: readonly string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString().trim()}`);
  return proc.stdout.toString();
}

export function repoRoot(cwd: string): string {
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

/** Tracked paths that exist in the working tree. */
export function trackedFiles(root: string): string[] {
  return git(root, ["ls-files", "-z"])
    .split("\0")
    .filter((p) => p !== "" && existsSync(posix.join(root, p)))
    .sort();
}

/** A file's text; `path` is repo-relative or absolute. */
export function readText(root: string, path: string): string {
  return readFileSync(posix.isAbsolute(path) ? path : posix.join(root, path), "utf8");
}

/** A file's bytes; `path` is repo-relative. */
export function readBytes(root: string, path: string): Uint8Array {
  return readFileSync(posix.join(root, path));
}

/** Removes one file (absolute path) if it is there. */
export function removeFile(path: string): void {
  rmSync(path, { force: true });
}

export function writeText(root: string, path: string, text: string): void {
  writeFileSync(posix.join(root, path), text);
}

export function ensureDir(root: string, dir: string): void {
  mkdirSync(posix.join(root, dir), { recursive: true });
}

export function exists(root: string, path: string): boolean {
  return existsSync(posix.join(root, path));
}

/** A file's text at a commit, or null when the commit does not have it. */
export function showAt(root: string, commit: string, path: string): string | null {
  const proc = Bun.spawnSync(["git", "show", `${commit}:${path}`], { cwd: root, stdout: "pipe", stderr: "pipe" });
  return proc.exitCode === 0 ? proc.stdout.toString() : null;
}

export function runCommand(cwd: string, cmd: readonly string[]): { code: number; out: string } {
  const proc = Bun.spawnSync([...cmd], { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode ?? 1, out: proc.stdout.toString() + proc.stderr.toString() };
}

export interface TreeEntry {
  mode: string;
  sha: string;
}

/** Every file of a commit's tree: path -> mode and blob id. */
export function treeAt(root: string, commit: string): Map<string, TreeEntry> {
  const out = new Map<string, TreeEntry>();
  for (const entry of git(root, ["ls-tree", "-r", "-z", "--full-tree", commit]).split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab === -1) continue;
    const [mode, , sha] = entry.slice(0, tab).split(" ") as [string, string, string];
    out.set(entry.slice(tab + 1), { mode, sha });
  }
  return out;
}

/** The contents of many blobs in one `git cat-file --batch` call. */
export function readBlobs(root: string, shas: Iterable<string>): Map<string, Uint8Array> {
  const ids = [...new Set(shas)];
  const out = new Map<string, Uint8Array>();
  if (ids.length === 0) return out;
  const proc = Bun.spawnSync(["git", "cat-file", "--batch"], { cwd: root, stdin: new TextEncoder().encode(`${ids.join("\n")}\n`), stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`git cat-file --batch failed: ${proc.stderr.toString().trim()}`);
  const buf = new Uint8Array(proc.stdout);
  let at = 0;
  for (const id of ids) {
    const nl = buf.indexOf(10, at);
    const [sha, type, size] = new TextDecoder().decode(buf.subarray(at, nl)).split(" ");
    if (sha !== id || type !== "blob" || size === undefined) throw new Error(`git cat-file: ${id} is not a blob`);
    const start = nl + 1;
    out.set(id, buf.slice(start, start + Number(size)));
    at = start + Number(size) + 1;
  }
  return out;
}
