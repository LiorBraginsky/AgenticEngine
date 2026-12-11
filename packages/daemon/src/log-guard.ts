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
 * Limits, on purpose: a sender that splits, encodes or re-cases a secret to dodge the shapes is not
 * caught (it could send the secret over the network anyway); console.dir/table are not patched
 * (the daemon does not use them). A line longer than 64 KB is cut after redaction.
 * `installCrashHandlers` sends an uncaught error through the same redactor before the exit.
 *
 * Size cap: the app shell opens daemon.log in append mode and says so with
 * AGENTIC_DAEMON_LOG_APPEND=1 (sidecar.rs). Only then can the file be cut in place while this
 * process holds it open: past the cap the content is copied to daemon.log.1 and the file is
 * truncated; the next line lands at offset 0.
 */
import { chmodSync, constants, copyFileSync, fstatSync, lstatSync, rmSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { formatWithOptions } from "node:util";

export const REDACTED = "[redacted]";

/** Shorter values are too likely to be ordinary words ("true", "prod") to replace everywhere. */
const MIN_SECRET_LENGTH = 8;

/** A value issued by a remote server (an OAuth token) must look like a token to be registered. */
const MIN_REMOTE_SECRET_LENGTH = 16;
/** Oldest entries are dropped past this (token rotation over a very long run). */
const MAX_REGISTERED = 4000;

const known = new Set<string>();
/** `known`, longest first, so a secret that contains another is replaced whole. */
let knownSorted: string[] = [];

/**
 * Remember a secret value so `redact` removes it wherever it appears. Also registers the
 * credential after an auth scheme ("Bearer abc…" registers "abc…" too) and the forms the value
 * takes when printed: URL-encoded, inside JSON, inside a quoted string.
 *
 * `remote: true` for a value a remote server chose (OAuth tokens): only a token-shaped value
 * (16+ characters, no spaces) is taken, so a hostile server cannot blank ordinary words in the
 * log by "issuing" them as tokens.
 */
export function registerSecret(value: string | undefined | null, opts: { remote?: boolean } = {}): void {
  if (typeof value !== "string") return;
  const v = value.trim();
  if (opts.remote && (v.length < MIN_REMOTE_SECRET_LENGTH || /\s/.test(v))) return;
  // "Bearer abc…": the credential alone too. Never a word of a longer value (ordinary words).
  const scheme = /^(?:Bearer|Basic|Token|ApiKey|Api-Key|Key)\s+(\S+)$/i.exec(v);
  const parts = scheme?.[1] ? [v, scheme[1]] : [v];
  let added = false;
  for (const p of parts) {
    const json = JSON.stringify(p).slice(1, -1);
    // The inspector quotes with ', " or ` (whichever needs no escape) and escapes only that quote.
    const bare = json.replaceAll('\\"', '"');
    for (const form of [p, encodeURIComponent(p), json, bare, bare.replaceAll("'", "\\'")]) {
      if (form.length < MIN_SECRET_LENGTH || known.has(form)) continue;
      known.add(form);
      added = true;
    }
  }
  if (!added) return;
  while (known.size > MAX_REGISTERED) {
    const oldest = known.values().next().value;
    if (oldest === undefined) break;
    known.delete(oldest);
  }
  knownSorted = [...known].sort((a, b) => b.length - a.length);
}

/**
 * A connector's env and header values are all kept in the Keychain, secret or not. A plain
 * folder path or a plain URL is not a credential, and blanking it everywhere would hide the one
 * thing an error message needs (and the model could not correct a wrong path). Everything else
 * is registered.
 */
export function registerConnectorValue(value: string): void {
  const v = value.trim();
  if (/^(?:[~.]{0,2}\/|[A-Za-z]:\\)[^\s]*$/.test(v)) return; // /Users/x/Notes, ~/x, ./x, C:\x
  if (/^https?:\/\/[^\s/@?#]+(?:\/[^\s?#@]*)?$/i.test(v)) return; // no userinfo, no query
  registerSecret(v);
}

/** Tests only: forget every registered value. */
export function _clearRegisteredSecrets(): void {
  known.clear();
  knownSorted = [];
}

/** Names whose value is a credential, anywhere inside a longer name (AWS_SECRET_ACCESS_KEY, x-api-key). */
const KV_NAMES =
  "secret|token|password|passwd|passphrase|pwd|api[-_]?key|apikey|access[-_]?key|private[-_]?key|account[-_]?key|credential|verifier|session[-_]?id|signature";

/**
 * Order matters: whole blocks first, then headers and schemes, then token shapes, then
 * name=value pairs. Every pattern is linear on a long line: no unbounded part in front of an
 * anchor (the 64 KB cap in `redact` is the second guard).
 */
const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, REDACTED],
  // https://user:password@host, https://token@host, redis://:password@host
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/]{1,1024}@/gi, `$1${REDACTED}@`],
  // Authorization / Cookie headers: the whole value, to the end of the line or the closing quote
  [
    /\b((?:proxy-)?authorization|(?:set-)?cookie)(\\?["']?\s*[:=]\s*\[?\s*\\?["']?)(?!\s*(?:(?:Bearer|Basic)\s+)?\[?redacted\])((?:Bearer|Basic)\s+)?[^"'\\\n]{4,}/gi,
    `$1$2$3${REDACTED}`,
  ],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // Basic credentials are base64: ask for a digit, "+", "/" or "=" so "Basic authentication" stays readable
  [/\b(Basic)\s+(?=[A-Za-z0-9+/]{0,512}[0-9+/=])[A-Za-z0-9+/=]{8,}/gi, `$1 ${REDACTED}`],
  // Anthropic, OpenAI and look-alikes; Stripe
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, REDACTED],
  [/\bwhsec_[A-Za-z0-9+/=]{20,}/g, REDACTED],
  // GitHub, GitLab, npm
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bnpm_[A-Za-z0-9]{30,}/g, REDACTED],
  // Slack
  [/\bx(?:ox[abeprs]|app)-[A-Za-z0-9-]{10,}/g, REDACTED],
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
  // Query-string credentials whose names are too ordinary to match outside a URL
  [/([?&](?:code|sig|key|state)=)[^\s&#"']{6,}/gi, `$1${REDACTED}`],
  // token=…, "api_key": "…", \"access_token\":\"…\", AWS_SECRET_ACCESS_KEY=…, password: …
  // Left alone: a value already redacted, and a plain number ("input_tokens": 123456).
  [
    new RegExp(
      `((?:${KV_NAMES})[A-Za-z0-9_-]{0,40}\\\\?["']?\\s*[:=]\\s*\\[?\\s*\\\\?["']?)(?!\\s*\\[?redacted\\]|\\d+(?:\\.\\d+)?(?![A-Za-z0-9_+/=-]))[^\\s"',;&\\\\\\]]{6,}`,
      "gi",
    ),
    `$1${REDACTED}`,
  ],
];

/** A longer line is cut (after redaction) with this marker. */
export const MAX_LINE_CHARS = 64 * 1024;
/** Read this much past the cut, so a secret that straddles it is still seen whole. */
const OVERLAP_CHARS = 4096;
const CUT_MARK = " …[cut]";

/**
 * `text` with every registered secret and every secret-shaped part replaced by "[redacted]".
 * At most `maxChars` of the text are kept; the rest is dropped, never passed through unread.
 */
export function redact(text: string, maxChars: number = MAX_LINE_CHARS): string {
  const long = text.length > maxChars;
  let out = long ? text.slice(0, maxChars + OVERLAP_CHARS) : text;
  for (const s of knownSorted) {
    if (out.includes(s)) out = out.split(s).join(REDACTED);
  }
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  if (!long) return out;
  // The cut may land inside the last marker, never inside a secret the window saw whole.
  return out.slice(0, maxChars) + CUT_MARK;
}

/** 10 MB of daemon.log, plus the same again as daemon.log.1. */
export const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024;
const CHECK_EVERY_BYTES = 64 * 1024;

/**
 * Cuts a log file this process appends to once it passes `maxBytes`: the content moves to
 * `<file>.1` (owner-only, replacing an older one, which early in a run is the previous run's
 * log) and the file is emptied in place. Safe only when the open handle is in append mode (the
 * caller guarantees it).
 */
export class LogCap {
  private pending: number;
  private readonly maxBytes: number;
  private readonly checkEvery: number;

  constructor(private readonly file: string, opts: { maxBytes?: number; checkEveryBytes?: number } = {}) {
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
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
      if (!st?.isFile() || st.size <= this.maxBytes) return;
      try {
        // Remove first and create exclusively: a link at <file>.1 is replaced, not written through.
        rmSync(`${this.file}.1`, { force: true });
        copyFileSync(this.file, `${this.file}.1`, constants.COPYFILE_EXCL);
        chmodSync(`${this.file}.1`, 0o600);
      } catch {
        // No room for the copy (a full disk): losing the kept part beats an uncapped log.
      }
      truncateSync(this.file, 0);
    } catch {
      // The cap must never break logging; the next check tries again.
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
  /** Tests inject sinks; default: the console methods that were there before. */
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * Route console.log/info/debug/warn/error/trace through `redact` (and the size cap). The
 * redacted line is printed by the console method that was there before, so flushing, ordering
 * and a failed write (full disk, closed pipe) behave exactly as without the guard. Returns a
 * function that restores the original console methods.
 */
export function installLogGuard(opts: LogGuardOpts = {}): () => void {
  const file = opts.dataDir ? join(opts.dataDir, "logs", "daemon.log") : undefined;
  const cap =
    opts.appendMode && file && (opts.onlyIfFd === undefined || fdIsFile(opts.onlyIfFd, file))
      ? new LogCap(file, opts.maxLogBytes !== undefined ? { maxBytes: opts.maxLogBytes } : {})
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
      const line = redact(formatWithOptions({ colors: false, depth: 4, maxStringLength: MAX_LINE_CHARS * 2 }, ...args));
      try {
        sink(line);
      } catch {
        // a log line must never take the daemon down
      }
      cap?.wrote(Buffer.byteLength(line) + 1);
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
 * and its message can quote a server's text. Print it through console.error (redacted) and
 * exit 1, which is what the runtime does anyway; the app shell restarts the daemon as before.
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
