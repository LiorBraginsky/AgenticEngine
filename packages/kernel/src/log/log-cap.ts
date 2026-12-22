import { chmodSync, constants, copyFileSync, fstatSync, ftruncateSync, lstatSync, renameSync, rmSync, truncateSync } from "node:fs";

export const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024;
const CHECK_EVERY_BYTES = 64 * 1024;
export const KEPT_LOGS = 5;

export class LogCap {
  private pending: number;
  private readonly maxBytes: number;
  private readonly maxKeptBytes: number;
  private readonly checkEvery: number;
  private prunedAtStart = false;

  private readonly fd: number | undefined;

  constructor(private readonly file: string, opts: { maxBytes?: number; maxKeptBytes?: number; checkEveryBytes?: number; fd?: number } = {}) {
    this.fd = opts.fd;
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
    this.maxKeptBytes = opts.maxKeptBytes ?? 2 * this.maxBytes;
    this.checkEvery = opts.checkEveryBytes ?? Math.min(CHECK_EVERY_BYTES, this.maxBytes);
    this.pending = this.checkEvery;
  }

  wrote(bytes: number): void {
    this.pending += bytes;
    if (this.pending < this.checkEvery) return;
    this.pending = 0;
    try {
      const st = lstatSync(this.file, { throwIfNoEntry: false });
      if (!st?.isFile()) return;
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
        rmSync(`${this.file}.1`, { force: true, recursive: true });
        copyFileSync(this.file, `${this.file}.1`, constants.COPYFILE_EXCL);
        chmodSync(`${this.file}.1`, 0o600);
      } catch {
      }
      this.dropPartsOverBudget();
      // Through the open handle when there is one: a link swapped in at the path after the
      // check above can then never be the thing that is emptied.
      if (this.fd === undefined) truncateSync(this.file, 0);
      else ftruncateSync(this.fd, 0);
    } catch {
    }
  }

  private moveKeptPartsUp(): void {
    for (let n = KEPT_LOGS; n >= 1; n--) {
      const from = `${this.file}.${n}`;
      try {
        const st = lstatSync(from, { throwIfNoEntry: false });
        if (!st) continue;
        if (n < KEPT_LOGS && st.isFile()) renameSync(from, `${this.file}.${n + 1}`);
        else rmSync(from, { force: true, recursive: true });
      } catch {
      }
    }
  }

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
      }
    }
  }
}

export function fdIsFile(fd: number, file: string): boolean {
  try {
    const a = fstatSync(fd);
    const b = lstatSync(file);
    return b.isFile() && a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}
