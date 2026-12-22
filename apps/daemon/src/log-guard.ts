import { join } from "node:path";
import { formatWithOptions } from "node:util";
import { fdIsFile, homeDir, LogCap, MAX_LINE_CHARS, pathExists as pathExistsOnDisk, redact, registerConnectorValue as registerConnectorValueWith } from "@agentic/kernel";

export {
  _clearRegisteredSecrets,
  _setClockForTests,
  CUT_MARK,
  DEFAULT_MAX_LOG_BYTES,
  fdIsFile,
  KEPT_LOGS,
  KEY_BLOCK_BEGIN,
  KEY_BLOCK_END,
  LogCap,
  MAX_LINE_CHARS,
  readAhead,
  redact,
  REDACTED,
  registerSecret,
} from "@agentic/kernel";

export function registerConnectorValue(value: string, pathExists: (path: string) => boolean = pathExistsOnDisk): void {
  registerConnectorValueWith(value, (v) => pathExists(v.startsWith("~/") ? join(homeDir(), v.slice(2)) : v));
}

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
  dataDir?: string;
  appendMode?: boolean;
  onlyIfFd?: number;
  maxLogBytes?: number | undefined;
  stamp?: () => string;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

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
    const print = method === "trace" ? (console.error.bind(console) as (...args: unknown[]) => void) : before;
    const sink = injected ?? ((line: string) => print("%s", line));
    console[method] = (...args: unknown[]): void => {
      try {
        const text = redact(formatWithOptions({ colors: false, depth: 4, maxStringLength: MAX_LINE_CHARS * 2 }, ...args));
        const line = stamped(opts.stamp, text);
        sink(line);
        cap?.wrote(Buffer.byteLength(line) + 1);
      } catch {
      }
    };
  };
  for (const m of TO_STDOUT) patch(m, opts.out);
  for (const m of ["trace", "warn", "error"] as const) patch(m, opts.err);
  return () => {
    for (const m of [...TO_STDOUT, ...TO_STDERR]) {
      const fn = original[m];
      if (fn) console[m] = fn;
    }
  };
}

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
