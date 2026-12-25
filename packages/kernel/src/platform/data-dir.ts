import "./test-isolation-guard.js";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { ensureDir, pathEntry } from "./files.js";

const DATA_FOLDER = ".agentic-engine";

export function defaultDataDir(home: string): string {
  return join(home, DATA_FOLDER);
}

export function resolveDataDir(env: Record<string, string | undefined> = Bun.env): string {
  return env.AGENTIC_DATA_DIR || defaultDataDir(env.HOME || homedir());
}

export function openDataDir(env: Record<string, string | undefined> = Bun.env): string {
  const dir = resolveDataDir(env);
  ensureDir(dir, { mode: 0o700 });
  const own = resolve(dir);
  if (basename(own) !== DATA_FOLDER || pathEntry(own)?.kind !== "folder") return dir;
  try {
    ensureDir(own, { mode: 0o700, enforceMode: true });
  } catch (err) {
    console.error("[daemon] the data folder could not be made private:", (err as { code?: unknown }).code);
  }
  return dir;
}
