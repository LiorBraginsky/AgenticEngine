/**
 * Routes the daemon's console through the redactor and keeps the log from growing without bound.
 *
 * The redactor and its registry of secret values are pure and live in the kernel
 * (@agentic/kernel, log/redact.ts); this file is the platform half and re-exports them.
 * `installLogGuard` routes every console.* call through `redact`, so a call site that forgets
 * cannot leak.
 * `installCrashHandlers` sends an uncaught error through the same redactor before the exit.
 *
 * Size cap: the app shell opens daemon.log in append mode and says so with
 * AGENTIC_DAEMON_LOG_APPEND=1 (sidecar.rs). Only then can the file be cut in place while this
 * process holds it open: past the cap the content is copied to daemon.log.1 and the file is
 * truncated; the next line lands at offset 0. Up to five earlier parts are kept (daemon.log.1
 * is the newest), within one size budget (see `LogCap`).
 *
 * Time: with `stamp`, every entry starts with the time it was written (the real entry point
 * passes UTC ISO time, the same clock as turns.log's `at`), so a line can be placed in the day
 * and matched with a turn. An entry of several lines (a stack, an object) has it on its first line.
 */
import { chmodSync, constants, copyFileSync, existsSync, fstatSync, ftruncateSync, lstatSync, renameSync, rmSync, truncateSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { formatWithOptions } from "node:util";
import { MAX_LINE_CHARS, redact, registerConnectorValue as registerConnectorValueWith } from "@agentic/kernel";

export {
  _clearRegisteredSecrets,
  _setClockForTests,
  CUT_MARK,
  KEY_BLOCK_BEGIN,
  KEY_BLOCK_END,
  MAX_LINE_CHARS,
  readAhead,
  redact,
  REDACTED,
  registerSecret,
} from "@agentic/kernel";

/**
 * `registerConnectorValue` of the kernel, asking this disk: a path-shaped value that exists
 * (`~/` meaning the home folder) is a path, not a credential, and is not registered.
 */
export function registerConnectorValue(value: string, pathExists: (path: string) => boolean = existsSync): void {
  registerConnectorValueWith(value, (v) => pathExists(v.startsWith("~/") ? join(homedir(), v.slice(2)) : v));
}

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

/** AGENTIC_DAEMON_LOG_MAX_BYTES, when it is a whole number of at least 64 KB. */
export function maxLogBytesFromEnv(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d{1,12}$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  return n >= 64 * 1024 ? n : undefined;
}

function stamped(stamp: (() => string) | undefined, text: string): string {
  if (!stamp) return text;
  try {
    return `${stamp()} ${text}`;
  } catch {
    return text;
  }
}

type ConsoleMethod = "log" | "info" | "debug" | "warn" | "error" | "trace";
const TO_STDOUT: readonly ConsoleMethod[] = ["log", "info", "debug"];
const TO_STDERR: readonly ConsoleMethod[] = ["warn", "error", "trace"];

export interface LogGuardOpts {
  /** <dataDir>; with `appendMode`, <dataDir>/logs/daemon.log is capped. */
  dataDir?: string;
  /** The shell opened daemon.log in append mode (AGENTIC_DAEMON_LOG_APPEND=1). */
  appendMode?: boolean;
  /**
   * With `appendMode`: cap only when this descriptor IS <dataDir>/logs/daemon.log (the real
   * entry point passes 1, stdout), so a daemon started by hand never cuts the app's live log.
   */
  onlyIfFd?: number;
  maxLogBytes?: number | undefined;
  /** The text put in front of every entry (the time). A stamp that throws is left out. */
  stamp?: () => string;
  /** Tests inject sinks; default: the console methods that were there before. */
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * Route console.log/info/debug/warn/error/trace through `redact` (and the size cap). The
 * redacted line is printed by the console method that was there before, so flushing, ordering
 * and a failed write (full disk, closed pipe) behave exactly as without the guard. A line of
 * plain strings is byte-identical (after the time, when `stamp` is given); objects and errors are printed in Node's `util.inspect`
 * style instead of Bun's (same content, other quoting). Returns a function that restores the
 * original console methods.
 */
export function installLogGuard(opts: LogGuardOpts = {}): () => void {
  const file = opts.dataDir ? join(opts.dataDir, "logs", "daemon.log") : undefined;
  const cap =
    opts.appendMode && file && (opts.onlyIfFd === undefined || fdIsFile(opts.onlyIfFd, file))
      ? new LogCap(file, { ...(opts.maxLogBytes !== undefined ? { maxBytes: opts.maxLogBytes } : {}), ...(opts.onlyIfFd !== undefined ? { fd: opts.onlyIfFd } : {}) })
      : undefined;
  const original: Partial<Record<ConsoleMethod, (...args: unknown[]) => void>> = {};
  const patch = (method: ConsoleMethod, injected: ((line: string) => void) | undefined): void => {
    const before = console[method].bind(console) as (...args: unknown[]) => void;
    original[method] = console[method];
    // trace's own output would add a stack through the unguarded path: print it as an error line.
    const print = method === "trace" ? (console.error.bind(console) as (...args: unknown[]) => void) : before;
    const sink = injected ?? ((line: string) => print("%s", line));
    console[method] = (...args: unknown[]): void => {
      // maxStringLength: a long string inside an object is not cut by the formatter in the
      // middle of a secret; `redact` bounds the whole line instead.
      try {
        const text = redact(formatWithOptions({ colors: false, depth: 4, maxStringLength: MAX_LINE_CHARS * 2 }, ...args));
        const line = stamped(opts.stamp, text);
        sink(line);
        cap?.wrote(Buffer.byteLength(line) + 1);
      } catch {
        // a log line must never take the daemon down (a closed pipe, an object that cannot be printed)
      }
    };
  };
  // "error" is patched last so "trace" binds the unguarded console.error.
  for (const m of TO_STDOUT) patch(m, opts.out);
  for (const m of ["trace", "warn", "error"] as const) patch(m, opts.err);
  return () => {
    for (const m of [...TO_STDOUT, ...TO_STDERR]) {
      const fn = original[m];
      if (fn) console[m] = fn;
    }
  };
}

/**
 * An uncaught error or unhandled rejection is printed by the runtime itself, past the guard,
 * and its message can quote a server's text. With these handlers it is printed through
 * console.error (redacted), then the process exits 1: exactly what Bun does without them
 * (checked on Bun 1.4.4: a throw in a timer, a rejected promise, a throw in a websocket handler
 * all end the process with code 1). The exit code matters to the app shell: sidecar.rs restarts
 * the daemon only after a non-zero exit and treats 0 as "told to stop".
 */
export function installCrashHandlers(exit: (code: number) => void = (code) => process.exit(code)): void {
  const die = (what: string) => (err: unknown): void => {
    try {
      console.error(`[daemon] ${what}:`, err);
    } finally {
      exit(1);
    }
  };
  process.on("uncaughtException", die("uncaught error"));
  process.on("unhandledRejection", die("unhandled rejection"));
}
