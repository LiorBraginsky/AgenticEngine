/**
 * A deterministic input corpus for schema parity tests: seed values plus generated mutations of
 * each seed (missing, extra and wrong-typed fields, null, empty and boundary-length strings, enum
 * and discriminator swaps, number edge cases, non-UUID ids, unicode). Used where one schema is
 * declared twice, on two zod majors, and both must accept, reject and output exactly the same.
 * Pure: no files, no clock; every random choice comes from the seeded generator.
 */

export interface Case {
  label: string;
  input: unknown;
}

type Path = readonly (string | number)[];

/** mulberry32: a small seeded PRNG, so a failing case reproduces from its label alone. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Values every position is replaced with: wrong types, null, number edge cases, empty containers. */
export const EDGE_VALUES: readonly unknown[] = [
  undefined, null, true, false,
  0, -0, 1, -1, 1.5, 2 ** 53 + 2, 1e21, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
  "", " ", "0", "true", "null", "undefined",
  [], [null], {}, { type: "x" },
  // Not JSON, but in-process callers can pass them: zod 3 and zod 4 tell objects apart differently.
  new Date(0), new Map(), new Set(), /x/, () => "x",
];

class Instance {}

/** Strings that trip format checks in one major and not the other: ids, urls, dates, unicode. */
export const EDGE_STRINGS: readonly string[] = [
  "3f2504e0-4f89-11d3-9a0c-0305e82c3301", // a v1 UUID
  "3F2504E0-4F89-41D3-9A0C-0305E82C3301", // upper case v4
  "00000000-0000-0000-0000-000000000000", // nil
  "ffffffff-ffff-ffff-ffff-ffffffffffff", // max
  "3f2504e0-4f89-11d3-9a0c-0305e82c330", // one hex short
  "3f2504e04f8911d39a0c0305e82c3301", // no dashes
  "not-a-uuid",
  "https://example.com", "https://example.com:443", "https://example.com:99999", "http://example.com",
  "https://user@example.com", "https://*.example.com", "https://example.com/", "HTTPS://EXAMPLE.COM",
  "mailto:a@b.c", "a@b.c", "javascript:alert(1)",
  "2026-12-16T00:00:00Z", "2026-12-16T00:00:00+02:00", "2026-12-16",
  "#1A2B3C", "#1a2b3c", "#1A2B3", "#1A2B3C4D", "1A2B3C", "#GGGGGG", "#1A2B3C\n", " #1A2B3C",
  "é", "e\u0301", "日本語", "🎨", "\u0000", "\ud800", "\udfff", "a\u200bb", "\u202eabc", "\ufeffx", "\n", "\t", "  padded  ",
  "__proto__", "constructor", "toString", "hasOwnProperty",
  "a", "A", "-", "_", "a-b", "a_b", "1", "-1", "1e3", "0x10",
];

/** Length limits used by the schemas under test; each is probed at limit - 1, limit and limit + 1. */
export const LENGTH_LIMITS: readonly number[] = [1, 24, 32, 64, 80, 100, 128, 200, 256, 4000, 4096, 8192, 16384, 20000, 512 * 1024];

const BOUNDARY_STRINGS: readonly string[] = LENGTH_LIMITS.flatMap((n) => [
  "a".repeat(Math.max(0, n - 1)),
  "a".repeat(n),
  "a".repeat(n + 1),
  // Surrogate pairs: zod counts UTF-16 code units in both majors; prove it at the edge.
  "🎨".repeat(Math.ceil(n / 2)),
  "é".repeat(n + 1),
]);

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;

/** Every identifier-like string in the seeds: the enum values and discriminators to swap in. */
export function wordsOf(seeds: readonly unknown[]): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (IDENT_RE.test(v)) out.add(v);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  seeds.forEach(walk);
  return [...out].sort();
}

/** Every node of a value with its path, root first. */
function nodes(value: unknown, path: Path = []): [Path, unknown][] {
  const out: [Path, unknown][] = [[path, value]];
  if (Array.isArray(value)) value.forEach((v, i) => out.push(...nodes(v, [...path, i])));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) out.push(...nodes(v, [...path, k]));
  }
  return out;
}

const DELETE = Symbol("delete");

/** A copy of `root` with the node at `path` replaced (or deleted). Own keys keep their order. */
function setAt(root: unknown, path: Path, value: unknown): unknown {
  if (path.length === 0) return value === DELETE ? undefined : value;
  const [head, ...rest] = path;
  if (Array.isArray(root)) {
    const copy = [...root];
    if (value === DELETE && rest.length === 0) copy.splice(head as number, 1);
    else copy[head as number] = setAt(copy[head as number], rest, value);
    return copy;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(root as Record<string, unknown>)) {
    if (k !== head) defineOwn(copy, k, v);
    else if (!(value === DELETE && rest.length === 0)) defineOwn(copy, k, setAt(v, rest, value));
  }
  return copy;
}

/** Own data property, even for "__proto__" (what JSON.parse produces for that key). */
function defineOwn(o: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });
}

function withKey(obj: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) defineOwn(copy, k, v);
  defineOwn(copy, key, value);
  return copy;
}

/** The replacement values tried at one node. */
function replacements(value: unknown, words: readonly string[]): [string, unknown][] {
  const out: [string, unknown][] = EDGE_VALUES.map((v, i) => [`edge${i}`, v]);
  if (typeof value === "string") {
    out.push(
      ["upper", value.toUpperCase()],
      ["lower", value.toLowerCase()],
      ["pad", ` ${value} `],
      ["nl", `${value}\n`],
      ["uni", `${value}é🎨`],
      ["cut", value.slice(1)],
      ["twice", value + value],
    );
    if (IDENT_RE.test(value)) words.forEach((w) => out.push([`word:${w}`, w]));
    EDGE_STRINGS.forEach((s, i) => out.push([`str${i}`, s]));
    BOUNDARY_STRINGS.forEach((s, i) => out.push([`len${i}`, s]));
  } else if (Array.isArray(value)) {
    out.push(["arr-empty", []], ["arr-dup", [...value, ...value.slice(0, 1)]], ["arr-null", [...value, null]]);
    out.push(["arr-33", Array.from({ length: 33 }, () => value[0] ?? "x")]);
    out.push(["arr-257", Array.from({ length: 257 }, () => value[0] ?? "x")]);
    out.push(["arr-257-bad", [...Array.from({ length: 256 }, () => value[0] ?? "x"), null]]);
    out.push(["arr-wrap", [value]], ["arr-to-obj", { ...value }]);
  } else if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    out.push(
      ["extra", withKey(obj, "extra", "x")],
      ["extra-proto", withKey(obj, "__proto__", "x")],
      ["extra-proto-obj", withKey(obj, "__proto__", { polluted: true })],
      ["extra-ctor", withKey(obj, "constructor", "x")],
      ["extra-undef", withKey(obj, "extra", undefined)],
      // Keys a key schema (record) can reject, with a valid-looking and a wrong-typed value.
      ["key-bad", withKey(obj, "bad key!", "x")],
      ["key-bad-num", withKey(obj, "bad key!", 5)],
      ["key-empty", withKey(obj, "", "x")],
      ["key-long", withKey(obj, "k".repeat(129), "x")],
      ["key-digit", withKey(obj, "1abc", "x")],
      ["obj-wrap", [obj]],
      ["obj-null-proto", Object.assign(Object.create(null) as object, obj)],
      ["obj-instance", Object.assign(new Instance(), obj)],
      ["obj-date", Object.assign(new Date(0), obj)],
    );
  } else if (typeof value === "number") {
    out.push(["n+1", value + 1], ["n-1", value - 1], ["n/2", value / 2], ["-n", -value]);
  }
  return out;
}

/** Every single-point mutation of `seed`: each node deleted, or replaced by each replacement value. */
export function* mutations(seed: unknown, words: readonly string[]): Generator<Case> {
  for (const [path, value] of nodes(seed)) {
    const at = path.join(".") || "<root>";
    if (path.length > 0) yield { label: `${at}:delete`, input: setAt(seed, path, DELETE) };
    for (const [name, v] of replacements(value, words)) yield { label: `${at}:${name}`, input: setAt(seed, path, v) };
  }
}

/** `count` compound mutations: two to four single-point mutations applied in sequence. */
export function* compoundMutations(seed: unknown, words: readonly string[], rand: () => number, count: number): Generator<Case> {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  for (let i = 0; i < count; i++) {
    let input = seed;
    const steps: string[] = [];
    const n = 2 + Math.floor(rand() * 3);
    for (let s = 0; s < n; s++) {
      const [path, value] = pick(nodes(input));
      const options = replacements(value, words);
      if (path.length > 0 && rand() < 0.2) {
        input = setAt(input, path, DELETE);
        steps.push(`${path.join(".")}:delete`);
      } else {
        const [name, v] = pick(options);
        input = setAt(input, path, v);
        steps.push(`${path.join(".") || "<root>"}:${name}`);
      }
    }
    yield { label: `compound ${steps.join(" + ")}`, input };
  }
}

/**
 * True when `v` holds an object JSON.parse can never produce: a Date, Map, Set, RegExp, function,
 * class instance or null-prototype object. zod 3 and zod 4 classify such objects differently, so
 * parity tests report differences on them apart from differences on wire-shaped (JSON) values.
 */
export function hasNonPlainObject(v: unknown): boolean {
  if (typeof v === "function") return true;
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  if (Array.isArray(v)) return proto !== Array.prototype || v.some(hasNonPlainObject);
  if (proto !== Object.prototype) return true;
  return Object.values(v).some(hasNonPlainObject);
}

/**
 * Deep sameness of two parsed values in every way a caller sees: own keys in the same order (so
 * JSON.stringify prints the same), undefined-valued keys, -0, NaN, prototypes and array holes.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b) || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const ka = Reflect.ownKeys(a);
  const kb = Reflect.ownKeys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return false;
    const da = Object.getOwnPropertyDescriptor(a, ka[i]!)!;
    const db = Object.getOwnPropertyDescriptor(b, kb[i]!)!;
    if (da.enumerable !== db.enumerable || !sameValue(da.value, db.value)) return false;
  }
  return true;
}

/**
 * A canonical text of a parsed value: key order, undefined-valued keys, -0, NaN, prototypes and
 * array holes all count, so two outputs that print the same are the same in every way a caller sees.
 */
export function canon(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "symbol" || typeof v === "function") return typeof v;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${Array.from({ length: v.length }, (_, i) => (i in v ? canon(v[i]) : "<hole>")).join(",")}]`;
  const proto = Object.getPrototypeOf(v) as object | null;
  const tag = proto === Object.prototype ? "" : proto === null ? "null-proto" : (proto.constructor?.name ?? "anon");
  const keys = Reflect.ownKeys(v).map((k) => {
    const d = Object.getOwnPropertyDescriptor(v, k)!;
    return `${String(k)}${d.enumerable ? "" : "(hidden)"}:${canon(d.value)}`;
  });
  return `${tag}{${keys.join(",")}}`;
}
