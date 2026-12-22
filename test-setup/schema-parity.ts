export interface Case {
  label: string;
  input: unknown;
}

type Path = readonly (string | number)[];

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

export const EDGE_VALUES: readonly unknown[] = [
  undefined, null, true, false,
  0, -0, 1, -1, 1.5, 2 ** 53 + 2, 1e21, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
  "", " ", "0", "true", "null", "undefined",
  [], [null], {}, { type: "x" },
  new Date(0), new Map(), new Set(), /x/, () => "x",
];

class Instance {}

export const EDGE_STRINGS: readonly string[] = [
  "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
  "3F2504E0-4F89-41D3-9A0C-0305E82C3301",
  "00000000-0000-0000-0000-000000000000",
  "ffffffff-ffff-ffff-ffff-ffffffffffff",
  "3f2504e0-4f89-11d3-9a0c-0305e82c330",
  "3f2504e04f8911d39a0c0305e82c3301",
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

export const LENGTH_LIMITS: readonly number[] = [1, 24, 32, 64, 80, 100, 128, 200, 256, 4000, 4096, 8192, 16384, 20000, 512 * 1024];

export function astral(units: number): string {
  const n = Math.max(0, units);
  return (n % 2 === 1 ? "a" : "") + "🎨".repeat(Math.floor(n / 2));
}

export function stringsAround(n: number): string[] {
  return [
    "a".repeat(Math.max(0, n - 1)),
    "a".repeat(n),
    "a".repeat(n + 1),
    astral(n - 1),
    astral(n),
    astral(n + 1),
    astral(n + 2),
    `${"a".repeat(Math.max(0, n - 1))}🎨`,
    "é".repeat(n + 1),
  ];
}

const BOUNDARY_STRINGS: readonly string[] = LENGTH_LIMITS.flatMap(stringsAround);

export const KEY_LIMITS: readonly number[] = LENGTH_LIMITS.filter((n) => n <= 256);

const BOUNDARY_KEYS: readonly string[] = [
  ...new Set(KEY_LIMITS.flatMap((n) => ["k".repeat(n), "k".repeat(n + 1), astral(n + 1), `${"k".repeat(Math.max(0, n - 1))}🎨`])),
];

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;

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

export function keysOf(values: readonly unknown[], extraNames: readonly string[] = []): Map<string, unknown[]> {
  const all = new Map<string, unknown[]>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        const list = all.get(k) ?? [];
        list.push(x);
        all.set(k, list);
        walk(x);
      }
    }
  };
  values.forEach(walk);
  for (const k of extraNames) if (!all.has(k)) all.set(k, []);
  return new Map([...all.keys()].sort().map((k) => [k, distinct(all.get(k)!, 2)]));
}

function distinct(xs: readonly unknown[], max: number): unknown[] {
  const texts = new Set<string>();
  const out: unknown[] = [];
  for (const x of xs) {
    const t = canon(x);
    if (out.length < max && !texts.has(t)) {
      texts.add(t);
      out.push(x);
    }
  }
  return out;
}

const KEY_VALUES: readonly unknown[] = [null, 0, "x"];

function nodes(value: unknown, path: Path = []): [Path, unknown][] {
  const out: [Path, unknown][] = [[path, value]];
  if (Array.isArray(value)) value.forEach((v, i) => out.push(...nodes(v, [...path, i])));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) out.push(...nodes(v, [...path, k]));
  }
  return out;
}

const DELETE = Symbol("delete");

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

function defineOwn(o: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });
}

function withKey(obj: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) defineOwn(copy, k, v);
  defineOwn(copy, key, value);
  return copy;
}

class Lazy {
  constructor(readonly make: () => unknown) {}
}
const force = (v: unknown): unknown => (v instanceof Lazy ? v.make() : v);

function replacements(value: unknown, words: readonly string[], keys: ReadonlyMap<string, readonly unknown[]>): [string, unknown][] {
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
      ["key-bad", withKey(obj, "bad key!", "x")],
      ["key-bad-num", withKey(obj, "bad key!", 5)],
      ["key-empty", withKey(obj, "", "x")],
      ["key-long", withKey(obj, "k".repeat(129), "x")],
      ["key-digit", withKey(obj, "1abc", "x")],
      ["obj-wrap", [obj]],
    );
    const siblings = distinct(Object.values(obj), 1);
    BOUNDARY_KEYS.forEach((k, i) => [...siblings, "x"].forEach((v, j) => out.push([`key-len${i}-${j}`, new Lazy(() => withKey(obj, k, v))])));
    for (const [k, seen] of keys) {
      if (Object.hasOwn(obj, k)) continue;
      [...KEY_VALUES, ...seen].forEach((v, j) => out.push([`add:${k}:${j}`, new Lazy(() => withKey(obj, k, v))]));
    }
    out.push(
      ["obj-null-proto", Object.assign(Object.create(null) as object, obj)],
      ["obj-instance", Object.assign(new Instance(), obj)],
      ["obj-date", Object.assign(new Date(0), obj)],
    );
  } else if (typeof value === "number") {
    out.push(["n+1", value + 1], ["n-1", value - 1], ["n/2", value / 2], ["-n", -value]);
  }
  return out;
}

export function* mutations(seed: unknown, words: readonly string[], keys: ReadonlyMap<string, readonly unknown[]> = new Map()): Generator<Case> {
  for (const [path, value] of nodes(seed)) {
    const at = path.join(".") || "<root>";
    if (path.length > 0) yield { label: `${at}:delete`, input: setAt(seed, path, DELETE) };
    for (const [name, v] of replacements(value, words, keys)) yield { label: `${at}:${name}`, input: setAt(seed, path, force(v)) };
  }
}

export function* compoundMutations(
  seed: unknown,
  words: readonly string[],
  rand: () => number,
  count: number,
  keys: ReadonlyMap<string, readonly unknown[]> = new Map(),
): Generator<Case> {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  for (let i = 0; i < count; i++) {
    let input = seed;
    const steps: string[] = [];
    const n = 2 + Math.floor(rand() * 3);
    for (let s = 0; s < n; s++) {
      const [path, value] = pick(nodes(input));
      const options = replacements(value, words, keys);
      if (path.length > 0 && rand() < 0.2) {
        input = setAt(input, path, DELETE);
        steps.push(`${path.join(".")}:delete`);
      } else {
        const [name, v] = pick(options);
        input = setAt(input, path, force(v));
        steps.push(`${path.join(".") || "<root>"}:${name}`);
      }
    }
    yield { label: `compound ${steps.join(" + ")}`, input };
  }
}

export function hasNonPlainObject(v: unknown): boolean {
  if (typeof v === "function") return true;
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  if (Array.isArray(v)) return proto !== Array.prototype || v.some(hasNonPlainObject);
  if (proto !== Object.prototype) return true;
  return Object.values(v).some(hasNonPlainObject);
}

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

export type Tree = string | readonly Tree[] | { readonly [k: string]: Tree };

type Def = Record<string, unknown>;

const lengthCheck = (kind: "min" | "max" | "length", n: unknown, counts: "units" | "code-points"): string =>
  kind === "min" && typeof n === "number" && n <= 1 ? `min ${n}` : `${kind} ${String(n)} ${counts}`;

const keyEntry = (name: string, t: Tree): Tree => {
  const node = t as { t?: string; inner?: Tree };
  const optional = node.t === "optional" || node.t === "unknown" || node.t === "any";
  const inner = node.t === "optional" ? (node.inner as Tree) : t;
  const bare = (inner as { t?: string }).t;
  return { key: name, optional: String(optional), schema: bare === "unknown" || bare === "any" ? { t: bare } : inner };
};

export function zod3Tree(schema: unknown): Tree {
  const d = (schema as { _def: Def })._def;
  const t = String(d["typeName"] ?? "?").replace(/^Zod/, "").toLowerCase();
  const sub = (k: string): Tree => zod3Tree(d[k]);
  switch (t) {
    case "object": {
      const shape = (d["shape"] as () => Record<string, unknown>)();
      const catchall = (d["catchall"] as { _def: Def })._def["typeName"] === "ZodNever" ? null : sub("catchall");
      return {
        t,
        mode: catchall === null ? String(d["unknownKeys"]) : "catchall",
        ...(catchall === null ? {} : { catchall }),
        keys: Object.entries(shape).map(([k, v]) => keyEntry(k, zod3Tree(v))),
      };
    }
    case "string":
      return {
        t,
        checks: (d["checks"] as Def[]).map((c) => {
          const kind = String(c["kind"]);
          if (kind === "min" || kind === "max" || kind === "length") return lengthCheck(kind, c["value"], "units");
          if (kind === "regex") return `regex ${String(c["regex"])}`;
          return kind === "trim" ? "trim" : `${kind} ${String(c["value"] ?? "")}`;
        }),
      };
    case "array": {
      const len = (k: string): unknown => (d[k] as { value?: unknown } | null)?.value;
      const checks: string[] = [];
      if (len("minLength") !== undefined) checks.push(`min ${String(len("minLength"))}`);
      if (len("maxLength") !== undefined) checks.push(`max ${String(len("maxLength"))}`);
      if (len("exactLength") !== undefined) checks.push(`length ${String(len("exactLength"))}`);
      return { t, element: sub("type"), checks };
    }
    case "record":
      return { t, key: sub("keyType"), value: sub("valueType") };
    case "union":
      return { t, options: (d["options"] as unknown[]).map(zod3Tree) };
    case "discriminatedunion":
      return { t: "union", discriminator: String(d["discriminator"]), options: (d["options"] as unknown[]).map(zod3Tree) };
    case "enum":
      return { t, values: (d["values"] as unknown[]).map((v) => JSON.stringify(v)) };
    case "literal":
      return { t, values: [JSON.stringify(d["value"])] };
    case "optional":
    case "nullable":
    case "default":
      return { t, inner: sub("innerType") };
    case "effects":
      return (d["effect"] as { type?: string }).type === "preprocess" ? sub("schema") : { t, inner: sub("schema") };
    default:
      return { t };
  }
}

function probeCheck(check: { _zod: { check?: (payload: unknown) => void } }): string {
  const payload = { value: { length: Number.MAX_SAFE_INTEGER }, issues: [] as Def[] };
  try {
    check._zod.check?.(payload);
  } catch {
    return "custom";
  }
  const iss = payload.issues[0];
  return iss?.["code"] === "too_big" && iss["origin"] === "string" && iss["inclusive"] === true ? lengthCheck("max", iss["maximum"], "units") : "custom";
}

export function zod4Tree(schema: unknown): Tree {
  const d = (schema as { _zod: { def: Def } })._zod.def;
  const t = String(d["type"]);
  const sub = (k: string): Tree => zod4Tree(d[k]);
  const checks = (d["checks"] as { _zod: { def: Def; check?: (payload: unknown) => void } }[] | undefined) ?? [];
  switch (t) {
    case "object": {
      const catchall = d["catchall"] === undefined ? undefined : String((d["catchall"] as { _zod: { def: Def } })._zod.def["type"]);
      const mode = catchall === undefined ? "strip" : catchall === "never" ? "strict" : catchall === "unknown" ? "passthrough" : "catchall";
      return {
        t,
        mode,
        ...(mode === "catchall" ? { catchall: sub("catchall") } : {}),
        keys: Object.entries(d["shape"] as Record<string, unknown>).map(([k, v]) => keyEntry(k, zod4Tree(v))),
      };
    }
    case "string":
      return {
        t,
        checks: checks.map((c) => {
          const cd = c._zod.def;
          const kind = String(cd["check"]);
          if (kind === "min_length") return lengthCheck("min", cd["minimum"], "code-points");
          if (kind === "max_length") return lengthCheck("max", cd["maximum"], "code-points");
          if (kind === "length_equals") return lengthCheck("length", cd["length"], "code-points");
          if (kind === "string_format") return cd["format"] === "regex" ? `regex ${String(cd["pattern"])}` : `format ${String(cd["format"])}`;
          if (kind === "overwrite") return (cd["tx"] as (s: string) => unknown)(" a ") === "a" ? "trim" : "overwrite";
          return kind === "custom" ? probeCheck(c) : kind;
        }),
      };
    case "array":
      return {
        t,
        element: sub("element"),
        checks: checks.map((c) => {
          const cd = c._zod.def;
          const kind = String(cd["check"]);
          if (kind === "min_length") return `min ${String(cd["minimum"])}`;
          if (kind === "max_length") return `max ${String(cd["maximum"])}`;
          return kind === "length_equals" ? `length ${String(cd["length"])}` : kind;
        }),
      };
    case "record":
      return { t, key: sub("keyType"), value: sub("valueType") };
    case "union":
      return {
        t,
        ...(typeof d["discriminator"] === "string" ? { discriminator: d["discriminator"] } : {}),
        options: (d["options"] as unknown[]).map(zod4Tree),
      };
    case "enum":
      return { t, values: Object.values(d["entries"] as Record<string, unknown>).map((v) => JSON.stringify(v)) };
    case "literal":
      return { t, values: (d["values"] as unknown[]).map((v) => JSON.stringify(v)) };
    case "optional":
    case "nullable":
    case "default":
      return { t, inner: sub("innerType") };
    case "pipe": {
      const inType = (d["in"] as { _zod: { def: Def } })._zod.def["type"];
      return inType === "transform" ? sub("out") : { t, in: sub("in"), out: sub("out") };
    }
    default:
      return { t };
  }
}

export function treeStrings(tree: Tree): string[] {
  if (typeof tree === "string") return [tree];
  if (Array.isArray(tree)) return tree.flatMap(treeStrings);
  return Object.values(tree as Record<string, Tree>).flatMap(treeStrings);
}

export function treeKeys(tree: Tree): string[] {
  if (typeof tree === "string") return [];
  if (Array.isArray(tree)) return tree.flatMap(treeKeys);
  const node = tree as Record<string, Tree>;
  const own = typeof node["key"] === "string" && "schema" in node ? [node["key"]] : [];
  return [...own, ...Object.values(node).flatMap(treeKeys)];
}

export function treeKeyLimits(tree: Tree): number[] {
  if (typeof tree === "string") return [];
  if (Array.isArray(tree)) return tree.flatMap(treeKeyLimits);
  const node = tree as Record<string, Tree>;
  const own = node["t"] === "record" ? treeLimits(node["key"]!) : [];
  return [...own, ...Object.values(node).flatMap(treeKeyLimits)];
}

export function treeLimits(tree: Tree): number[] {
  return treeStrings(tree).flatMap((s) => {
    const m = /^(?:min|max|length) (\d+)/.exec(s);
    return m ? [Number(m[1])] : [];
  });
}
