/**
 * A cross-process lock file for rotating the ChatGPT refresh token: the sign-in CLI and every
 * daemon take the same lock before they refresh or write the record, so a spent refresh token
 * is never used twice (OpenAI answers `refresh_token_reused` and the user must sign in again).
 *
 *  - `O_EXCL` create; the holder writes a random owner id and only removes a file that still
 *    holds it.
 *  - The holder touches the file every `staleMs / 6` (heartbeat), so "stale" means the holder
 *    died, not that it is slow. A stale file is taken over.
 *  - Fencing: a takeover can still happen (a Mac asleep mid-refresh, a race between two
 *    contenders on one stale file). So the holder calls `stillHeld()` right before each step
 *    that must not run twice (the refresh request, the Keychain write) and stops if it lost.
 *
 * The path is keyed to the Keychain item, not to the data dir: daemons started with different
 * AGENTIC_DATA_DIR values still share one record, so they must share one lock.
 */
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { openSync, closeSync, writeSync, readFileSync, statSync, unlinkSync, mkdirSync, utimesSync } from "node:fs";
import { randomUUID } from "node:crypto";

export const LOCK_STALE_MS = 30_000;

/** The one lock path the CLI and every daemon share for one Keychain service. */
export function chatgptLockPath(service: string, home: string = homedir()): string {
  return join(home, ".agentic-engine", "locks", `${service}.chatgpt-oauth.lock`);
}

export interface LockOpts {
  /** How long to wait for another holder. */
  waitMs: number;
  staleMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Lock {
  /** False once another process took the lock over: stop before the next step. */
  stillHeld(): boolean;
  release(): void;
}

function tryCreate(path: string, owner: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  try {
    writeSync(fd, owner);
  } catch (err: unknown) {
    closeSync(fd);
    unlinkSync(path); // never leave an ownerless file that blocks everyone for the stale window
    throw err;
  }
  closeSync(fd);
  return true;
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

function holds(path: string, owner: string): boolean {
  try {
    return readFileSync(path, "utf8") === owner;
  } catch {
    return false;
  }
}

/** Resolves to the held lock, or null when it stayed busy for `waitMs`. */
export async function acquireLock(path: string, opts: LockOpts): Promise<Lock | null> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const staleMs = opts.staleMs ?? LOCK_STALE_MS;
  const owner = randomUUID();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = now() + opts.waitMs;
  for (;;) {
    if (tryCreate(path, owner)) {
      const beat = setInterval(() => {
        try {
          if (holds(path, owner)) utimesSync(path, new Date(), new Date());
        } catch {
          // Lost or removed: stillHeld() reports it.
        }
      }, Math.max(1, Math.floor(staleMs / 6)));
      beat.unref();
      return {
        stillHeld: () => holds(path, owner),
        release: () => {
          clearInterval(beat);
          // A takeover can land between the read and the unlink; fencing makes that harmless
          // (the new holder's stillHeld() then fails and it stops).
          if (holds(path, owner)) {
            try {
              unlinkSync(path);
            } catch {
              // Already removed.
            }
          }
        },
      };
    }
    if (removeIfStale(path, staleMs, now())) continue;
    if (now() >= deadline) return null;
    await sleep(opts.pollMs ?? 100);
  }
}
