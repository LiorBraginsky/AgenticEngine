import { dirname } from "node:path";
import { openSync, closeSync, writeSync, readFileSync, statSync, unlinkSync, mkdirSync, utimesSync } from "node:fs";
import { randomUUID } from "node:crypto";

export const LOCK_STALE_MS = 30_000;

export interface LockOpts {
  waitMs: number;
  staleMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface Lock {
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
    unlinkSync(path);
    throw err;
  }
  closeSync(fd);
  return true;
}

function removeIfStale(path: string, staleMs: number, now: number): boolean {
  try {
    if (now - statSync(path).mtimeMs <= staleMs) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

function holds(path: string, owner: string): boolean {
  try {
    return readFileSync(path, "utf8") === owner;
  } catch {
    return false;
  }
}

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
        }
      }, Math.max(1, Math.floor(staleMs / 6)));
      beat.unref();
      return {
        stillHeld: () => holds(path, owner),
        release: () => {
          clearInterval(beat);
          if (holds(path, owner)) {
            try {
              unlinkSync(path);
            } catch {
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
