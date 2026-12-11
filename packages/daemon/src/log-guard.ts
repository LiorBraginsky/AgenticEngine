/**
 * Keeps secrets out of the daemon's logs and keeps the log from growing without bound.
 *
 * Why: the daemon's stdout/stderr is <dataDir>/logs/daemon.log in the app. Text the daemon does
 * not write itself ends up there: a connector's (MCP server's) error text and stderr, a model
 * vendor's error detail, a voice worker's stderr. Any of them can quote a token, an API key or an
 * Authorization header. Two layers:
 *   1. exact values: every secret the daemon resolves (Keychain keys, connector env/header values,
 *      OAuth tokens, the per-install token) is registered and replaced wherever it appears;
 *   2. shapes: well-known token formats, `Bearer …`, `password=…`, URL userinfo, PEM keys.
 * `installLogGuard` routes every console.* call through `redact`, so a call site that forgets
 * cannot leak. Over-redaction is accepted; a missed secret is not.
 *
 * Not covered: output that never passes console.* (a runtime crash dump printed by Bun itself).
 *
 * Size cap: the app shell opens daemon.log in append mode and says so with
 * AGENTIC_DAEMON_LOG_APPEND=1 (sidecar.rs). Only then can the file be cut in place while this
 * process holds it open: past the cap the content is copied to daemon.log.1 and the file is
 * truncated; the next line lands at offset 0.
 */
import { chmodSync, copyFileSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { formatWithOptions } from "node:util";

export const REDACTED = "[redacted]";

/** Shorter values are too likely to be ordinary words ("true", "prod") to replace everywhere. */
const MIN_SECRET_LENGTH = 8;

const known = new Set<string>();
/** `known`, longest first, so a secret that contains another is replaced whole. */
let knownSorted: string[] = [];

/**
 * Remember a secret value so `redact` removes it wherever it appears. Also registers the part
 * after an auth scheme ("Bearer abc…" registers "abc…" too) and the URL-encoded form.
 */
export function registerSecret(value: string | undefined | null): void {
  if (typeof value !== "string") return;
  const v = value.trim();
  // "Bearer abc…": the credential alone too. Not any word of a longer value (ordinary words).
  const scheme = /^[A-Za-z][A-Za-z0-9-]{1,20}\s+(\S+)$/.exec(v);
  const parts = scheme?.[1] ? [v, scheme[1]] : [v];
  let added = false;
  for (const p of parts) {
    for (const form of [p, encodeURIComponent(p)]) {
      if (form.length < MIN_SECRET_LENGTH || known.has(form)) continue;
      known.add(form);
      added = true;
    }
  }
  if (added) knownSorted = [...known].sort((a, b) => b.length - a.length);
}

/** Tests only: forget every registered value. */
export function _clearRegisteredSecrets(): void {
  known.clear();
  knownSorted = [];
}

const KV_NAMES =
  "authorization|proxy-authorization|x-api-key|api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|client[-_]?secret|secret|password|passwd|token|cookie|set-cookie";

/** Order matters: whole blocks first, then schemes, then token shapes, then name=value pairs. */
const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  // https://user:password@host
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // Basic credentials are base64: ask for a digit, "+", "/" or "=" so "Basic authentication" stays readable
  [/\b(Basic)\s+(?=[A-Za-z0-9+/]*[0-9+/=])[A-Za-z0-9+/=]{8,}/g, `$1 ${REDACTED}`],
  // Anthropic, OpenAI and look-alikes
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  // GitHub
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  // Slack
  [/\bxox[abeprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  // Google API key and OAuth access token
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\bya29\.[A-Za-z0-9._-]{20,}/g, REDACTED],
  // Hugging Face, Notion
  [/\bhf_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\b(?:ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{32,})/g, REDACTED],
  // AWS access key id
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED],
  // token=…, "api_key": "…", password: … (a value that is already redacted or a scheme is left)
  [
    new RegExp(`((?:${KV_NAMES})["']?\\s*[:=]\\s*["']?)(?!\\[redacted\\]|(?:Bearer|Basic)\\s)[^\\s"',;&]{6,}`, "gi"),
    `$1${REDACTED}`,
  ],
];

/** `text` with every registered secret and every secret-shaped part replaced by "[redacted]". */
export function redact(text: string): string {
  let out = text;
  for (const s of knownSorted) {
    if (out.includes(s)) out = out.split(s).join(REDACTED);
  }
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/** 10 MB of daemon.log, plus the same again as daemon.log.1. */
export const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024;
const CHECK_EVERY_BYTES = 64 * 1024;

/**
 * Cuts a log file this process appends to once it passes `maxBytes`: the content moves to
 * `<file>.1` (owner-only, replacing an older one) and the file is emptied in place. Safe only
 * when the open handle is in append mode (the caller guarantees it).
 */
export class LogCap {
  private pending: number;
  private failed = false;
  private readonly maxBytes: number;
  private readonly checkEvery: number;

  constructor(private readonly file: string, opts: { maxBytes?: number; checkEveryBytes?: number } = {}) {
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
    this.checkEvery = opts.checkEveryBytes ?? Math.min(CHECK_EVERY_BYTES, this.maxBytes);
    this.pending = this.checkEvery; // the first write checks: a restart may inherit a large file
  }

  /** Call after writing `bytes` to the log. */
  wrote(bytes: number): void {
    this.pending += bytes;
    if (this.pending < this.checkEvery || this.failed) return;
    this.pending = 0;
    try {
      if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) <= this.maxBytes) return;
      copyFileSync(this.file, `${this.file}.1`);
      chmodSync(`${this.file}.1`, 0o600);
      truncateSync(this.file, 0);
    } catch {
      // The cap must never break logging; stop trying (a broken disk will not heal per line).
      this.failed = true;
    }
  }
}

/** AGENTIC_DAEMON_LOG_MAX_BYTES, when it is a whole number of at least 64 KB. */
export function maxLogBytesFromEnv(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d{1,12}$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  return n >= 64 * 1024 ? n : undefined;
}

type ConsoleMethod = "log" | "info" | "debug" | "warn" | "error";
const TO_STDOUT: readonly ConsoleMethod[] = ["log", "info", "debug"];
const TO_STDERR: readonly ConsoleMethod[] = ["warn", "error"];

export interface LogGuardOpts {
  /** <dataDir>; with `appendMode`, <dataDir>/logs/daemon.log is capped. */
  dataDir?: string;
  /** The shell opened daemon.log in append mode (AGENTIC_DAEMON_LOG_APPEND=1). */
  appendMode?: boolean;
  maxLogBytes?: number | undefined;
  /** Tests inject sinks; default process.stdout / process.stderr. */
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * Route console.log/info/debug/warn/error through `redact` (and the size cap). Returns a
 * function that restores the original console methods.
 */
export function installLogGuard(opts: LogGuardOpts = {}): () => void {
  const cap = opts.appendMode && opts.dataDir
    ? new LogCap(join(opts.dataDir, "logs", "daemon.log"), opts.maxLogBytes !== undefined ? { maxBytes: opts.maxLogBytes } : {})
    : undefined;
  const out = opts.out ?? ((l: string) => void process.stdout.write(l));
  const err = opts.err ?? ((l: string) => void process.stderr.write(l));
  const original: Partial<Record<ConsoleMethod, (...args: unknown[]) => void>> = {};
  const patch = (method: ConsoleMethod, sink: (line: string) => void): void => {
    original[method] = console[method];
    console[method] = (...args: unknown[]): void => {
      const line = `${redact(formatWithOptions({ colors: false, depth: 4 }, ...args))}\n`;
      sink(line);
      cap?.wrote(Buffer.byteLength(line));
    };
  };
  for (const m of TO_STDOUT) patch(m, out);
  for (const m of TO_STDERR) patch(m, err);
  return () => {
    for (const m of [...TO_STDOUT, ...TO_STDERR]) {
      const fn = original[m];
      if (fn) console[m] = fn;
    }
  };
}
