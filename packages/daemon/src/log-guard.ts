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
 * Limits of the shapes, on purpose (exact values have none of them): a name and its value must be
 * on one line with at most 4 spaces around the separator; an unquoted value ends at a space or
 * one of , ; & ) } ]; a value shorter than 6 characters or a plain number is left; a quoted value
 * ends at the first quote, escaped or not.
 * Other limits: a sender that splits, encodes or re-cases a secret to dodge the shapes is not
 * caught (it could send the secret over the network anyway); console.dir/table are not patched
 * (the daemon does not use them). Only the first 64 KB of a line are read and kept (see `redact` for how the cut avoids a half-read secret).
 * `installCrashHandlers` sends an uncaught error through the same redactor before the exit.
 *
 * Size cap: the app shell opens daemon.log in append mode and says so with
 * AGENTIC_DAEMON_LOG_APPEND=1 (sidecar.rs). Only then can the file be cut in place while this
 * process holds it open: past the cap the content is copied to daemon.log.1 and the file is
 * truncated; the next line lands at offset 0.
 */
import { chmodSync, constants, copyFileSync, existsSync, fstatSync, ftruncateSync, lstatSync, rmSync, truncateSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { formatWithOptions } from "node:util";

export const REDACTED = "[redacted]";

/** Shorter values are too likely to be ordinary words ("true", "prod") to replace everywhere. */
const MIN_SECRET_LENGTH = 8;

/** Remote-chosen values (OAuth tokens) are bounded: the oldest go first on rotation. */
const MAX_REMOTE_REGISTERED = 2000;

/** No real token is longer; a server issuing huge "tokens" must not grow the registry without bound. */
const MAX_REMOTE_VALUE_CHARS = 16 * 1024;
/** Lines of one multi-line value registered on their own (a 4096-bit key block has about 50). */
const MAX_LINES_PER_VALUE = 200;
/** Secrets the user or this install owns: kept for the life of the process. */
const local = new Set<string>();
/** Values a remote server chose: bounded, and they can never push a local secret out. */
const remote = new Set<string>();
/** Both sets, longest first, so a secret that contains another is replaced whole. */
let knownSorted: string[] = [];

/**
 * Remember a secret value so `redact` removes it wherever it appears. Also registers the
 * credential after an auth scheme ("Bearer abc…" registers "abc…" too) and the forms the value
 * takes when printed: URL-encoded, inside JSON, inside a quoted string.
 *
 * `remote: true` for a value a remote server chose (OAuth tokens): only a token-shaped value
 * (16+ characters, no spaces, letters AND digits) is taken, so a hostile server cannot blank
 * ordinary words in the log by "issuing" them as tokens. (It can still blank a long identifier
 * that mixes letters and digits; that hides text, it reveals nothing.)
 */
export function registerSecret(value: string | undefined | null, opts: { remote?: boolean } = {}): void {
  if (typeof value !== "string") return;
  const v = value.trim();
  if (opts.remote && (v.length < 16 || v.length > MAX_REMOTE_VALUE_CHARS || /\s/.test(v) || !/[0-9]/.test(v) || !/[A-Za-z]/.test(v))) return;
  const set = opts.remote ? remote : local;
  // "Bearer abc…": the credential alone too. Never a word of a longer value (ordinary words).
  const scheme = /^(?:Bearer|Basic|Token|ApiKey|Api-Key|Key)\s+(\S+)$/i.exec(v);
  const parts = scheme?.[1] ? [v, scheme[1]] : [v];
  // A value of several lines (a key block, a service-account file) is also printed line by line:
  // connector stderr is read by lines, and the inspector breaks a long string at each newline.
  // A bounded number of lines, and never a key block's BEGIN/END line alone: every key block
  // has the same ones, and blanking them would hide another, unregistered block from its rule.
  if (/[\r\n]/.test(v)) {
    for (const raw of v.split(/[\r\n]+/, MAX_LINES_PER_VALUE)) {
      const line = raw.trim();
      if (!KEY_BLOCK_MARKER_LINE.test(line)) parts.push(line);
    }
  }
  let added = false;
  for (const p of parts) {
    const json = JSON.stringify(p).slice(1, -1);
    // The inspector quotes with ', " or ` (whichever needs no escape) and escapes only that quote.
    const bare = json.replaceAll('\\"', '"');
    const url = encodeURIComponent(p);
    const forms = [p, url, url.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()), json, json.replaceAll("/", "\\/"), bare, bare.replaceAll("'", "\\'")];
    for (const form of forms) {
      if (form.length < MIN_SECRET_LENGTH || local.has(form)) continue;
      if (remote.has(form)) {
        if (opts.remote) continue;
        remote.delete(form); // now known as a local secret: pinned
      }
      set.add(form);
      added = true;
    }
  }
  if (!added) return;
  while (remote.size > MAX_REMOTE_REGISTERED) {
    const oldest = remote.values().next().value;
    if (oldest === undefined) break;
    remote.delete(oldest);
  }
  knownSorted = [...local, ...remote].sort((a, b) => b.length - a.length);
}

/**
 * A connector's env and header values are all kept in the Keychain, secret or not. A folder or
 * file that exists on this disk is a path, not a credential: blanking it everywhere would hide
 * the one thing an error message needs (and the model could not correct a wrong path).
 * Everything else is registered, a URL included (a webhook URL is a credential).
 */
export function registerConnectorValue(value: string, pathExists: (path: string) => boolean = existsSync): void {
  const v = value.trim();
  if (/^(?:~?\/|\.{1,2}\/)/.test(v) && !/\s/.test(v)) {
    try {
      if (pathExists(v.startsWith("~/") ? join(homedir(), v.slice(2)) : v)) return;
    } catch {
      // not a readable path: treat it as a secret
    }
  }
  registerSecret(v);
}

/** Tests only: forget every registered value. */
export function _clearRegisteredSecrets(): void {
  local.clear();
  remote.clear();
  knownSorted = [];
}

/** Names whose value is a credential, anywhere inside a longer name (AWS_SECRET_ACCESS_KEY, x-api-key). */
const KV_NAMES =
  "secret|token|password|passwd|passphrase|pwd|api[-_]?key|apikey|access[-_]?key|private[-_]?key|account[-_]?key|credential|verifier|session[-_]?id|signature";

/** Space between a name, its separator and its value: bounded, and never across a line break. */
const GAP = "[ \\t]{0,4}";
/** A value already redacted (with or without a scheme) is left as it is. */
const DONE = `(?![ \\t]{0,10}(?:(?:Bearer|Basic)[ \\t]{1,4})?\\[?redacted\\])`;
/** A quote as it appears in JSON, in JSON inside JSON, and so on: up to 6 backslashes. */
const Q = `\\\\{0,6}["']`;
const KV_HEAD = `((?:${KV_NAMES})[A-Za-z0-9_-]{0,40}(?:${Q})?${GAP}[:=]${GAP}\\[?${GAP}`;

/**
 * Order matters: whole blocks first, then headers and schemes, then token shapes, then
 * name=value pairs. Every pattern is linear on a long line: every repeat that sits in front of
 * something that can fail is bounded, and no two repeats of the same class sit next to each
 * other (the 64 KB cap in `redact` is the second guard).
 */
/** A word boundary, or the spot right after an escaped \\n, \\r or \\t (a string printed inside an object or JSON). */
const B = "(?:\\b|(?<=\\\\[nrt]))";

/** A line that is only a key block's BEGIN or END marker. */
const KEY_BLOCK_MARKER_LINE = /^-----(?:BEGIN|END) [A-Z ]{0,40}PRIVATE KEY-----$/;
/** Where a private-key block starts and where it ends (connector stderr is read line by line). */
export const KEY_BLOCK_BEGIN = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/;
export const KEY_BLOCK_END = /-----END [A-Z ]{0,40}PRIVATE KEY-----/;

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, REDACTED],
  // https://user:password@host, https://token@host, redis://:password@host
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/]{1,1024}@/gi, `$1${REDACTED}@`],
  // Authorization / Cookie headers: the whole value, to the end of the line or the closing quote
  [
    new RegExp(
      `\\b((?:proxy-)?authorization|(?:set-)?cookie)(\\\\?["']?${GAP}[:=]${GAP}\\[?${GAP}\\\\?["']?)${DONE}((?:Bearer|Basic)[ \\t]{1,4})?[^"'\\\\\\n]{4,}`,
      "gi",
    ),
    `$1$2$3${REDACTED}`,
  ],
  [new RegExp(`${B}(Bearer)[ \\t]{1,8}[A-Za-z0-9._~+/=-]{8,}`, "gi"), `$1 ${REDACTED}`],
  // Basic credentials are base64: ask for a digit, "+", "/" or "=" so "Basic authentication" stays readable
  [new RegExp(`${B}(Basic)[ \\t]{1,8}(?=[A-Za-z0-9+/]{0,512}[0-9+/=])[A-Za-z0-9+/=]{8,}`, "gi"), `$1 ${REDACTED}`],
  // Anthropic, OpenAI and look-alikes; Stripe
  [new RegExp(`${B}sk-[A-Za-z0-9_-]{16,}`, "g"), REDACTED],
  [new RegExp(`${B}[sr]k_(?:live|test)_[A-Za-z0-9]{16,}`, "g"), REDACTED],
  [new RegExp(`${B}whsec_[A-Za-z0-9+/=]{20,}`, "g"), REDACTED],
  // GitHub, GitLab, npm
  [new RegExp(`${B}(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`, "g"), REDACTED],
  [new RegExp(`${B}glpat-[A-Za-z0-9_-]{20,}`, "g"), REDACTED],
  [new RegExp(`${B}npm_[A-Za-z0-9]{30,}`, "g"), REDACTED],
  // Slack
  [new RegExp(`${B}x(?:ox[abeprs]|app)-[A-Za-z0-9-]{10,}`, "g"), REDACTED],
  // Google API key and OAuth access token
  [new RegExp(`${B}AIza[0-9A-Za-z_-]{30,}`, "g"), REDACTED],
  [new RegExp(`${B}ya29\\.[A-Za-z0-9._-]{20,}`, "g"), REDACTED],
  // Hugging Face, Notion
  [new RegExp(`${B}hf_[A-Za-z0-9]{20,}`, "g"), REDACTED],
  [new RegExp(`${B}(?:ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{32,})`, "g"), REDACTED],
  // AWS access key id
  [new RegExp(`${B}(?:AKIA|ASIA)[A-Z0-9]{16}\\b`, "g"), REDACTED],
  // JWT
  // (the first part is bounded: "-" is both in the class and a word boundary, so an unbounded
  // one made every "eyJ" in a long run a start that scans to the end of the run)
  [new RegExp(`${B}eyJ[A-Za-z0-9_-]{8,1024}\\.[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*)?`, "g"), REDACTED],
  // Query-string credentials whose names are too ordinary to match outside a URL
  [/([?&](?:code|sig|key|state)=)[^\s&#"']{6,}/gi, `$1${REDACTED}`],
  // password: "a quoted value, spaces included", \"access_token\":\"…\": to the closing quote
  [new RegExp(`${KV_HEAD}${Q})${DONE}[^"'\\\\\\n]{6,}`, "gi"), `$1${REDACTED}`],
  // token=…, AWS_SECRET_ACCESS_KEY=…, password: … (unquoted: to the next space or separator)
  // Left alone: a value already redacted, and a plain number ("input_tokens": 123456).
  [
    new RegExp(`${KV_HEAD})${DONE}(?!\\d+(?:\\.\\d+)?(?![^\\s"',;&\\\\\\]})]))[^\\s"',;&\\\\\\]})]{6,}`, "gi"),
    `$1${REDACTED}`,
  ],
];

/** A longer line is cut (see `redact`) with this marker. */
export const MAX_LINE_CHARS = 64 * 1024;
export const CUT_MARK = " …[cut]";

/** Every registered value and every secret-shaped part of `text` replaced; no size limit. */
function redactAll(text: string): string {
  // Registered values first: a value that contains a key block must still match whole.
  let out = text;
  for (const s of knownSorted) {
    if (out.includes(s)) out = out.split(s).join(REDACTED);
  }
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/** How far past a cut the text is read to see whether the cut went through a secret. */
const MIN_READ_AHEAD = 4096;
const MAX_READ_AHEAD = 256 * 1024;

/** Read-ahead for a cut: longer than the longest registered value, so none is seen only in part. */
export function readAhead(): number {
  return Math.min(MAX_READ_AHEAD, Math.max(MIN_READ_AHEAD, (knownSorted[0]?.length ?? 0) + 1));
}

/**
 * `text` with every registered secret and every secret-shaped part replaced by "[redacted]".
 *
 * A text longer than `maxChars` is cut, and the cut checks itself instead of guessing where a
 * secret may start: the first `maxChars` are redacted once alone and once together with the
 * text that follows them (`readAhead`), and only what both results agree on is kept. Where the
 * cut went through a secret (a registered value, a token, a URL's user:password before its "@",
 * a value whose first digits alone look like a plain number), the wider reading replaces it and
 * the two results part ways right there. The limit is on what is read; "[redacted]" in place of
 * shorter values can make the result a little longer.
 * Not covered: a shape token longer than the read-ahead (4 KB) whose end is needed to recognise
 * it, and a registered value longer than 256 KB.
 */
export function redact(text: string, maxChars: number = MAX_LINE_CHARS): string {
  if (text.length <= maxChars) return redactAll(text);
  const alone = redactAll(text.slice(0, maxChars));
  const wider = redactAll(text.slice(0, maxChars + readAhead()));
  let same = 0;
  const limit = Math.min(alone.length, wider.length);
  while (same < limit && alone.charCodeAt(same) === wider.charCodeAt(same)) same++;
  return alone.slice(0, same) + CUT_MARK;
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

  private readonly fd: number | undefined;

  /** `fd`: this process's open handle on `file`. When given, the cut empties that handle, and only while it still is `file`. */
  constructor(private readonly file: string, opts: { maxBytes?: number; checkEveryBytes?: number; fd?: number } = {}) {
    this.fd = opts.fd;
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
      // Through the open handle when there is one: a link swapped in at the path after the
      // check above can then never be the thing that is emptied.
      if (this.fd === undefined) truncateSync(this.file, 0);
      else if (fdIsFile(this.fd, this.file)) ftruncateSync(this.fd, 0);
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
 * and a failed write (full disk, closed pipe) behave exactly as without the guard. A line of
 * plain strings is byte-identical; objects and errors are printed in Node's `util.inspect`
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
        const line = redact(formatWithOptions({ colors: false, depth: 4, maxStringLength: MAX_LINE_CHARS * 2 }, ...args));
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
