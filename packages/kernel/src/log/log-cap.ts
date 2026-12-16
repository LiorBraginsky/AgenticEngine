/**
 * Keeps a log file that this process appends to within a size budget: past the cap its content
 * moves to <file>.1 and the file is emptied in place, so the open handle keeps writing at offset
 * 0. Up to five earlier parts are kept (<file>.1 is the newest), within one size budget (see
 * `LogCap`). The daemon's console guard (apps/daemon/src/log-guard.ts) drives it.
 */
import { chmodSync, constants, copyFileSync, fstatSync, ftruncateSync, lstatSync, renameSync, rmSync, truncateSync } from "node:fs";

/** 10 MB of daemon.log, plus at most twice that in kept parts (daemon.log.1 … .5). */
export const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024;
const CHECK_EVERY_BYTES = 64 * 1024;
/**
 * How many earlier parts are kept next to the live log: <file>.1 (newest) … <file>.5. The app
 * shell keeps the same number when it starts a run (sidecar.rs KEPT_LOGS): each start moves the
 * previous run's log to .1, so the last five runs can be read, not only the last one.
 */
export const KEPT_LOGS = 5;

/**
 * Cuts a log file this process appends to once it passes `maxBytes`: the content moves to
 * `<file>.1` (owner-only), the parts kept before move up one number, and the file is emptied
 * in place. Safe only when the open handle is in append mode (the caller guarantees it).
 *
 * The kept parts share one size budget (`maxKeptBytes`, default twice `maxBytes`): from the
 * newest on, a part that no longer fits is removed with everything older; the newest part
 * there is always stays. So a part cut at the cap leaves room for the runs before it, and the
 * disk use is at most about three times the cap (30 MB by default). The budget is also applied
 * at the first write of a run (the shell has just added a part).
 */
export class LogCap {
  private pending: number;
  private readonly maxBytes: number;
  private readonly maxKeptBytes: number;
  private readonly checkEvery: number;
  private prunedAtStart = false;

  private readonly fd: number | undefined;

  /** `fd`: this process's open handle on `file`. When given, the cut empties that handle, and only while it still is `file`. */
  constructor(private readonly file: string, opts: { maxBytes?: number; maxKeptBytes?: number; checkEveryBytes?: number; fd?: number } = {}) {
    this.fd = opts.fd;
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
    this.maxKeptBytes = opts.maxKeptBytes ?? 2 * this.maxBytes;
    this.checkEvery = opts.checkEveryBytes ?? Math.min(CHECK_EVERY_BYTES, this.maxBytes);
    this.pending = this.checkEvery; // the first write checks: a restart may inherit a large file
  }

  /** Call after writing `bytes` to the log. Never throws; a failed cut is tried again later. */
  wrote(bytes: number): void {
    this.pending += bytes;
    if (this.pending < this.checkEvery) return;
    this.pending = 0;
    try {
      // lstat: a link put where the log should be is left alone, never followed.
      const st = lstatSync(this.file, { throwIfNoEntry: false });
      if (!st?.isFile()) return;
      // With our open handle: nothing is copied or emptied unless the path still is that handle.
      if (this.fd !== undefined && !fdIsFile(this.fd, this.file)) return;
      if (st.size <= this.maxBytes) {
        if (!this.prunedAtStart) this.dropPartsOverBudget();
        this.prunedAtStart = true;
        return;
      }
      this.prunedAtStart = true;
      try {
        this.moveKeptPartsUp();
        // Exclusive create: <file>.1 was just moved away or removed, so a link there is never written through.
        rmSync(`${this.file}.1`, { force: true, recursive: true }); // still there only when the move failed
        copyFileSync(this.file, `${this.file}.1`, constants.COPYFILE_EXCL);
        chmodSync(`${this.file}.1`, 0o600);
      } catch {
        // No room for the copy (a full disk): losing the kept part beats an uncapped log.
      }
      this.dropPartsOverBudget();
      // Through the open handle when there is one: a link swapped in at the path after the
      // check above can then never be the thing that is emptied.
      if (this.fd === undefined) truncateSync(this.file, 0);
      else ftruncateSync(this.fd, 0);
    } catch {
      // The cap must never break logging; the next check tries again.
    }
  }

  /** <file>.1 → .2 … .4 → .5; the oldest is removed. Only plain files move: anything else at a numbered name (a link, a folder) is removed, never followed. */
  private moveKeptPartsUp(): void {
    for (let n = KEPT_LOGS; n >= 1; n--) {
      const from = `${this.file}.${n}`;
      try {
        const st = lstatSync(from, { throwIfNoEntry: false });
        if (!st) continue;
        if (n < KEPT_LOGS && st.isFile()) renameSync(from, `${this.file}.${n + 1}`);
        else rmSync(from, { force: true, recursive: true });
      } catch {
        // one name that cannot be moved or removed does not stop the others
      }
    }
  }

  /** From the newest part on: the first part that no longer fits the budget goes, with everything older. The newest part there is always stays. */
  private dropPartsOverBudget(): void {
    let total = 0;
    let seen = 0;
    let over = false;
    for (let n = 1; n <= KEPT_LOGS; n++) {
      const part = `${this.file}.${n}`;
      try {
        const st = lstatSync(part, { throwIfNoEntry: false });
        if (!st) continue;
        if (st.isFile() && !over) {
          total += st.size;
          if (seen++ === 0 || total <= this.maxKeptBytes) continue;
          over = true;
        }
        rmSync(part, { force: true, recursive: true });
      } catch {
        // one part that cannot be read or removed does not stop the others
      }
    }
  }
}

/** True when file descriptor `fd` is `file` (same device and inode): this process logs into it. */
export function fdIsFile(fd: number, file: string): boolean {
  try {
    const a = fstatSync(fd);
    const b = lstatSync(file);
    return b.isFile() && a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}
