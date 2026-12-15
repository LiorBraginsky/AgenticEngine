/**
 * The move kit's only door to git and the file system. Commands are argument arrays, never shell
 * strings.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
