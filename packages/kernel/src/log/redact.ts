export const REDACTED = "[redacted]";

const MIN_SECRET_LENGTH = 8;

const MAX_REMOTE_REGISTERED = 2000;

const MAX_REMOTE_VALUE_CHARS = 4096;
const MAX_LINES_PER_VALUE = 200;
const local = new Set<string>();
const remote = new Set<string>();
let knownSorted: string[] = [];

export function registerSecret(value: string | undefined | null, opts: { remote?: boolean } = {}): void {
  if (typeof value !== "string") return;
  const v = value.trim();
  if (opts.remote && (v.length < 16 || v.length > MAX_REMOTE_VALUE_CHARS || /\s/.test(v) || !/[0-9]/.test(v) || !/[A-Za-z]/.test(v))) return;
  const set = opts.remote ? remote : local;
  const scheme = /^(?:Bearer|Basic|Token|ApiKey|Api-Key|Key)\s+(\S+)$/i.exec(v);
  const parts = scheme?.[1] ? [v, scheme[1]] : [v];
  if (/[\r\n]/.test(v)) for (const raw of v.split(/[\r\n]+/, MAX_LINES_PER_VALUE)) parts.push(raw.trim());
  let added = false;
  for (const p of parts) {
    const json = JSON.stringify(p).slice(1, -1);
    const bare = json.replaceAll('\\"', '"');
    let url = p;
    try {
      url = encodeURIComponent(p);
    } catch {
    }
    const forms = [p, url, url.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()), json, json.replaceAll("/", "\\/"), bare, bare.replaceAll("'", "\\'")];
    for (const form of forms) {
      if (form.length < MIN_SECRET_LENGTH || local.has(form)) continue;
      if (remote.has(form)) {
        if (opts.remote) continue;
        remote.delete(form);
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

export function registerConnectorValue(value: string, pathExists: (path: string) => boolean): void {
  const v = value.trim();
  if (/^(?:~?\/|\.{1,2}\/)/.test(v) && !/\s/.test(v)) {
    try {
      if (pathExists(v)) return;
    } catch {
    }
  }
  registerSecret(v);
}

export function _clearRegisteredSecrets(): void {
  local.clear();
  remote.clear();
  knownSorted = [];
}

const KV_NAMES =
  "secret|token|password|passwd|passphrase|pwd|api[-_]?key|apikey|access[-_]?key|private[-_]?key|account[-_]?key|credential|verifier|session[-_]?id|signature";

const GAP = "[ \\t]{0,4}";
const DONE = `(?![ \\t]{0,10}(?:(?:Bearer|Basic)[ \\t]{1,4})?\\[?redacted\\])`;
const Q = `\\\\{0,6}["']`;
const KV_HEAD = `((?:${KV_NAMES})[A-Za-z0-9_-]{0,40}(?:${Q})?${GAP}[:=]${GAP}\\[?${GAP}`;

const B = "(?:\\b|(?<=\\\\[nrt]))";

export const KEY_BLOCK_BEGIN = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/;
export const KEY_BLOCK_END = /-----END [A-Z ]{0,40}PRIVATE KEY-----/;

interface SecretShape {
  readonly name: string;
  readonly pattern: RegExp;
}

const SECRET_SHAPES: readonly SecretShape[] = [
  { name: "private-key-block", pattern: /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g },
  { name: "url-credentials", pattern: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/]{1,1024}(?=@)/gi },
  { name: "authorization-or-cookie", pattern: new RegExp(
    `${B}((?:proxy-)?authorization|(?:set-)?cookie)(\\\\?["']?${GAP}[:=]${GAP}\\[?${GAP}\\\\?["']?)${DONE}((?:Bearer|Basic)[ \\t]{1,4})?[^"'\\\\\\n]{4,}`,
    "gi",
  ) },
  { name: "bearer", pattern: new RegExp(`${B}(Bearer[ \\t]{1,8})[A-Za-z0-9._~+/=-]{8,}`, "gi") },
  { name: "basic", pattern: new RegExp(`${B}(Basic[ \\t]{1,8})(?=[A-Za-z0-9+/]{0,512}[0-9+/=])[A-Za-z0-9+/=]{8,}`, "gi") },
  { name: "sk-key", pattern: new RegExp(`${B}sk-[A-Za-z0-9_-]{16,}`, "g") },
  { name: "stripe-key", pattern: new RegExp(`${B}[sr]k_(?:live|test)_[A-Za-z0-9]{16,}`, "g") },
  { name: "webhook-secret", pattern: new RegExp(`${B}whsec_[A-Za-z0-9+/=]{20,}`, "g") },
  { name: "github-token", pattern: new RegExp(`${B}(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`, "g") },
  { name: "gitlab-token", pattern: new RegExp(`${B}glpat-[A-Za-z0-9_-]{20,}`, "g") },
  { name: "npm-token", pattern: new RegExp(`${B}npm_[A-Za-z0-9]{30,}`, "g") },
  { name: "slack-token", pattern: new RegExp(`${B}x(?:ox[abeprs]|app)-[A-Za-z0-9-]{10,}`, "g") },
  { name: "aiza-key", pattern: new RegExp(`${B}AIza[0-9A-Za-z_-]{30,}`, "g") },
  { name: "ya29-token", pattern: new RegExp(`${B}ya29\\.[A-Za-z0-9._-]{20,}`, "g") },
  { name: "hugging-face-token", pattern: new RegExp(`${B}hf_[A-Za-z0-9]{20,}`, "g") },
  { name: "notion-token", pattern: new RegExp(`${B}(?:ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{32,})`, "g") },
  { name: "aws-key-id", pattern: new RegExp(`${B}(?:AKIA|ASIA)[A-Z0-9]{16}\\b`, "g") },
  { name: "jwt", pattern: new RegExp(`${B}eyJ[A-Za-z0-9_-]{8,1024}\\.[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*)?`, "g") },
  { name: "url-query-secret", pattern: /([?&](?:code|sig|key|state)=)[^\s&#"']{6,}/gi },
  { name: "json-parse-word", pattern: /(JSON Parse error: Unexpected identifier \\{0,6}")[^"\\\n]+/g },
  { name: "json-parse-escape", pattern: /(JSON Parse error: \\{0,6}"\\{1,12}u).{1,16}?(?=\\{0,6}" is not a valid unicode escape)/g },
  { name: "named-secret-quoted", pattern: new RegExp(`${KV_HEAD}${Q})${DONE}[^"'\\\\\\n]{6,}`, "gi") },
  { name: "named-secret-bare", pattern: new RegExp(`${KV_HEAD})${DONE}(?!\\d+(?:\\.\\d+)?(?![^\\s"',;&\\\\\\]})]))[^\\s"',;&\\\\\\]})]{6,}`, "gi") },
];

export const MAX_LINE_CHARS = 64 * 1024;
export const CUT_MARK = " …[cut]";

const FILLER = "\u0001";
const KNOWN_BUDGET_MS = 300;
let clock: () => number = () => performance.now();
export function _setClockForTests(fn?: () => number): void {
  clock = fn ?? (() => performance.now());
}
const MAX_KNOWN_STEPS = 50_000;

function knownSpans(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  let steps = 0;
  const started = clock();
  for (const s of knownSorted) {
    if (clock() - started > KNOWN_BUDGET_MS) return [[0, text.length]];
    let at = text.indexOf(s);
    while (at >= 0) {
      let last = at;
      for (;;) {
        if (++steps > MAX_KNOWN_STEPS) return [[0, text.length]];
        const next = text.lastIndexOf(s, last + s.length - 1);
        if (next <= last) break;
        last = next;
      }
      found.push([at, last + s.length]);
      at = text.indexOf(s, last + s.length);
    }
  }
  return mergeSpans(found);
}

function mergeSpans(spans: Array<[number, number]>): Array<[number, number]> {
  spans.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [start, end] of spans) {
    const prev = out[out.length - 1];
    if (prev && start <= prev[1]) {
      if (end > prev[1]) prev[1] = end;
    } else out.push([start, end]);
  }
  return out;
}

function shapeSpans(text: string, spans: Array<[number, number]>): void {
  for (const { pattern } of SECRET_SHAPES) {
    for (const m of text.matchAll(pattern)) {
      let kept = 0;
      for (let g = 1; g < m.length; g++) kept += m[g]?.length ?? 0;
      if (kept < m[0].length) spans.push([m.index + kept, m.index + m[0].length]);
    }
  }
}

function redactAll(text: string): string {
  const spans: Array<[number, number]> = [];
  const known = knownSpans(text);
  for (const span of known) spans.push(span);
  shapeSpans(text, spans);
  if (known.length > 0) {
    let masked = "";
    let pos = 0;
    for (const [start, end] of known) {
      masked += text.slice(pos, start) + FILLER.repeat(end - start);
      pos = end;
    }
    shapeSpans(masked + text.slice(pos), spans);
  }
  if (spans.length === 0) return text;
  let out = "";
  let pos = 0;
  for (const [start, end] of mergeSpans(spans)) {
    out += text.slice(pos, start) + REDACTED;
    pos = end;
  }
  return out + text.slice(pos);
}

const MIN_READ_AHEAD = 4096;
const MAX_READ_AHEAD = 256 * 1024;

export function readAhead(): number {
  return Math.min(MAX_READ_AHEAD, Math.max(MIN_READ_AHEAD, (knownSorted[0]?.length ?? 0) + 1));
}

export function redact(text: string, maxChars: number = MAX_LINE_CHARS, after?: (redacted: string) => string): string {
  const read = (part: string): string => (after ? after(redactAll(part)) : redactAll(part));
  if (text.length <= maxChars) return read(text);
  const alone = read(text.slice(0, maxChars));
  const wider = read(text.slice(0, maxChars + readAhead()));
  let same = 0;
  const limit = Math.min(alone.length, wider.length);
  while (same < limit && alone.charCodeAt(same) === wider.charCodeAt(same)) same++;
  return alone.slice(0, same) + CUT_MARK;
}
