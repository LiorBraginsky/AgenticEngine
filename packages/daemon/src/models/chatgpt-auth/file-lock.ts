/**
 * A cross-process lock file for rotating the ChatGPT refresh token: the sign-in CLI and the
 * daemon take the same lock before they write the record, so a spent refresh token is never
 * used twice (OpenAI answers `refresh_token_reused` and the user must sign in again).
 *
 * `O_EXCL` create; the holder writes a random owner id and only removes a file that still
 * holds it. A file older than `staleMs` is taken over: callers bound their work well below it
 * (the refresh request has its own 10 s deadline against a 30 s stale window).
 */
import { join } from "node:path";
import { openSync, closeSync, writeSync, readFileSync, statSync, unlinkSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";

export const LOCK_STALE_MS = 30_000;

/** The one lock path the CLI and the daemon share. */
export function chatgptLockPath(dataDir: string): string {
  return join(dataDir, "chatgpt-oauth.lock");
}

export interface LockOpts {
  /** How long to wait for another holder. */
  waitMs: number;
  staleMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type Release = () => void;

function tryCreate(path: string, owner: string): boolean {
  try {
    const fd = openSync(path, "wx", 0o600);
    try {
      writeSync(fd, owner);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

/** True when a stale file was removed (so the caller retries at once). */
function removeIfStale(path: string, staleMs: number, now: number): boolean {
  try {
    if (now - statSync(path).mtimeMs <= staleMs) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false; // gone already, or not ours to judge: the next create attempt decides
  }
}

/** Resolves to a release function, or null when the lock stayed busy for `waitMs`. */
export async function acquireLock(path: string, opts: LockOpts): Promise<Release | null> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const staleMs = opts.staleMs ?? LOCK_STALE_MS;
  const owner = randomUUID();
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const deadline = now() + opts.waitMs;
  for (;;) {
    if (tryCreate(path, owner)) {
      return () => {
        try {
          if (readFileSync(path, "utf8") === owner) unlinkSync(path);
        } catch {
          // Already removed (taken over as stale): nothing to release.
        }
      };
    }
    if (removeIfStale(path, staleMs, now())) continue;
    if (now() >= deadline) return null;
    await sleep(opts.pollMs ?? 100);
  }
}
