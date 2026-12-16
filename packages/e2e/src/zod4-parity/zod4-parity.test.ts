/**
 * Parity proof for the move of @agentic/protocol (frozen) and @agentic/voice-wire from zod 3 to
 * zod 4: for every exported schema, the zod 3 copy (the *.test-util.ts oracles) and the shipped zod 4
 * schema accept and reject the same inputs and produce the same parsed value (same keys, same key
 * order, same values). The corpus is every frame the test suite parsed (frames.json: harvested from
 * a full `bun test` run, strings over 256 characters cut, since the schemas only check their length),
 * every value nested in those frames, and seeded mutations of each (test-setup/schema-parity.ts).
 * Every schema's structure (zod3Tree, zod4Tree) is also compared, so a key no input carries, an
 * unknown-key mode or a length check that counts code points shows even where no case reaches it.
 * One known class of disagreement is counted and printed, not failed: inputs JSON cannot carry (a
 * Date or Map holding the right keys, a class instance or RegExp as a record; see hasNonPlainObject),
 * because no wire frame can hold them.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as nextProtocol from "@agentic/protocol";
import * as nextVoice from "@agentic/voice-wire";
import {
  canon,
  compoundMutations,
  hasNonPlainObject,
  keysOf,
  KEY_LIMITS,
  LENGTH_LIMITS,
  mutations,
  sameValue,
  seeded,
  treeKeyLimits,
  treeKeys,
  treeLimits,
  treeStrings,
  wordsOf,
  zod3Tree,
  zod4Tree,
  type Case,
} from "../../../../test-setup/schema-parity.js";
import * as oldProtocol from "./zod3-protocol.test-util.js";
import * as oldVoice from "./zod3-voice-wire.test-util.js";

interface AnySchema {
  safeParse(input: unknown): { success: boolean; data?: unknown };
}
type Module = Record<string, unknown>;

const PACKAGES: { name: string; next: Module; old: Module }[] = [
  { name: "protocol", next: nextProtocol, old: oldProtocol },
  { name: "voice-wire", next: nextVoice, old: oldVoice },
];

const isSchema = (v: unknown): v is AnySchema =>
  v !== null && typeof v === "object" && typeof (v as { safeParse?: unknown }).safeParse === "function";

const schemaNames = (m: Module): string[] => Object.keys(m).filter((k) => isSchema(m[k])).sort();

function loadFrames(): Record<string, unknown[]> {
  const raw: unknown = JSON.parse(readFileSync(join(import.meta.dir, "frames.json"), "utf8"));
  if (raw === null || typeof raw !== "object") throw new Error("frames.json is not an object");
  const out: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) throw new Error(`frames.json ${k} is not a list`);
    out[k] = v;
  }
  return out;
}

const frames = loadFrames();
const allFrames = Object.values(frames).flat();

/** Every value nested in the frames (the frames themselves included), once. */
function nestedValues(values: readonly unknown[]): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  const walk = (v: unknown): void => {
    const key = canon(v);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(v);
    }
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  values.forEach(walk);
  return out;
}

const nested = nestedValues(allFrames);
const words = wordsOf(allFrames);

/** Every key name in the frames and in either major's schemas: each is added to every object. */
const keys = keysOf(
  allFrames,
  PACKAGES.flatMap(({ next, old }) => schemaNames(old).flatMap((k) => [...treeKeys(zod3Tree(old[k])), ...treeKeys(zod4Tree(next[k]))])),
);

/** Shape of a value: identifier-like strings kept (discriminators, enum values), other strings and numbers erased. */
function shape(v: unknown): string {
  if (typeof v === "string") return /^[a-z_][a-z0-9_-]{0,39}$/.test(v) ? JSON.stringify(v) : "s";
  if (typeof v === "number") return "n";
  if (Array.isArray(v)) return `[${v.length === 0 ? "" : shape(v[0])}${v.length > 1 ? ",.." : ""}]`;
  if (v !== null && typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `${k}:${shape(x)}`).join(",")}}`;
  return String(v);
}

const MAX_SEEDS = 32;

/** Seeds of a schema: nested values the zod 3 schema accepts, one per shape, at most MAX_SEEDS spread evenly. */
function seedsFor(old: AnySchema): unknown[] {
  const byShape = new Map<string, unknown>();
  for (const v of nested) {
    if (!old.safeParse(v).success) continue;
    const s = shape(v);
    if (!byShape.has(s)) byShape.set(s, v);
  }
  const all = [...byShape.values()];
  if (all.length <= MAX_SEEDS) return all;
  return Array.from({ length: MAX_SEEDS }, (_, i) => all[Math.floor((i * all.length) / MAX_SEEDS)]);
}

type Outcome = { kind: "ok"; data: unknown } | { kind: "rejected" } | { kind: "threw"; name: string };

function run(schema: AnySchema, input: unknown): Outcome {
  try {
    const r = schema.safeParse(input);
    return r.success ? { kind: "ok", data: r.data } : { kind: "rejected" };
  } catch (err) {
    return { kind: "threw", name: err instanceof Error ? err.name : "non-Error" };
  }
}

const same = (a: Outcome, b: Outcome): boolean =>
  a.kind === b.kind && (a.kind !== "ok" || sameValue(a.data, (b as { data: unknown }).data)) && (a.kind !== "threw" || a.name === (b as { name: string }).name);

const describeOutcome = (o: Outcome): string =>
  o.kind === "ok" ? `ok ${canon(o.data).slice(0, 200)}` : o.kind === "threw" ? `threw ${o.name}` : "rejected";

interface Comparison {
  count: number;
  accepted: number;
  /** Disagreements on inputs that hold only JSON-shaped values: each one is a wire change. */
  mismatches: string[];
  /** Disagreements on inputs holding a non-plain object (see hasNonPlainObject): counted, reported, not wire-reachable. */
  nonPlain: number;
}

/** Runs every case through both schemas. */
function compare(old: AnySchema, next: AnySchema, cases: Iterable<Case>): Comparison {
  const r: Comparison = { count: 0, accepted: 0, mismatches: [], nonPlain: 0 };
  for (const c of cases) {
    r.count++;
    const a = run(old, c.input);
    const b = run(next, c.input);
    if (a.kind === "ok") r.accepted++;
    if (same(a, b)) continue;
    if (hasNonPlainObject(c.input)) r.nonPlain++;
    else if (r.mismatches.length < 20) {
      r.mismatches.push(`${c.label}: zod3 ${describeOutcome(a)} | zod4 ${describeOutcome(b)} | input ${canon(c.input).slice(0, 200)}`);
    }
  }
  return r;
}

/** FNV-1a of a name: each schema gets its own seeded stream. */
const hash = (s: string): number => [...s].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261);

/** The corpus for one schema: all nested frame values, every single mutation of each seed, and compound mutations. */
function* corpus(name: string, old: AnySchema): Generator<Case> {
  for (const [i, v] of nested.entries()) yield { label: `frame-value ${i}`, input: v };
  const seeds = seedsFor(old);
  const rand = seeded(hash(name));
  for (const [i, seed] of seeds.entries()) {
    for (const c of mutations(seed, words, keys)) yield { label: `seed ${i} ${c.label}`, input: c.input };
    for (const c of compoundMutations(seed, words, rand, 30, keys)) yield { label: `seed ${i} ${c.label}`, input: c.input };
  }
}

let totalCases = 0;
let totalAccepted = 0;
let totalNonPlain = 0;

describe.each(PACKAGES)("zod 4 parity: $name", ({ name, next, old }) => {
  test("the same exports, and the same schema exports, as the zod 3 copy", () => {
    expect(Object.keys(next).sort()).toEqual(Object.keys(old).sort());
    expect(schemaNames(next)).toEqual(schemaNames(old));
    expect(schemaNames(next).length).toBeGreaterThan(0);
  });

  test("non-schema exports are unchanged (constants, regexes, tables)", () => {
    for (const key of Object.keys(old)) {
      const a = old[key];
      const b = next[key];
      if (isSchema(a) || typeof a === "function") continue;
      if (a instanceof RegExp) expect(String(b)).toBe(String(a));
      else expect(canon(b)).toBe(canon(a));
    }
  });

  test("enum and union option lists are unchanged", () => {
    for (const key of schemaNames(old)) {
      const a = (old[key] as { options?: unknown }).options;
      const b = (next[key] as { options?: unknown }).options;
      if (!Array.isArray(a)) continue;
      expect(Array.isArray(b)).toBe(true);
      if (a.every((x) => typeof x === "string")) expect(b).toEqual(a);
      else expect((b as unknown[]).length).toBe(a.length);
    }
  });

  test("every schema has the zod 3 copy's structure (keys, optionality, unknown-key mode, options, checks)", () => {
    const differ = schemaNames(old).filter((key) => canon(zod4Tree(next[key])) !== canon(zod3Tree(old[key])));
    for (const key of differ) expect({ key, tree: zod4Tree(next[key]) }).toEqual({ key, tree: zod3Tree(old[key]) });
    expect(differ).toEqual([]);
  });

  test("no zod 4 string length check counts code points (a native .max(), or a .min() over 1)", () => {
    const counted = schemaNames(next).flatMap((key) => treeStrings(zod4Tree(next[key])).filter((s) => s.endsWith(" code-points")).map((s) => `${key}: ${s}`));
    expect(counted).toEqual([]);
  });

  test("every length limit in the schemas is one the corpus probes around", () => {
    const limits = schemaNames(old).flatMap((key) => [...treeLimits(zod3Tree(old[key])), ...treeLimits(zod4Tree(next[key]))]);
    expect(limits.length).toBeGreaterThan(0);
    expect(limits.filter((n) => !LENGTH_LIMITS.includes(n))).toEqual([]);
    const keyLimits = schemaNames(old).flatMap((key) => [...treeKeyLimits(zod3Tree(old[key])), ...treeKeyLimits(zod4Tree(next[key]))]);
    expect(keyLimits.filter((n) => !KEY_LIMITS.includes(n))).toEqual([]);
  });

  for (const key of schemaNames(old)) {
    test(`${key}: same accept/reject and same parsed output on the corpus`, () => {
      const oldSchema = old[key] as AnySchema;
      const r = compare(oldSchema, next[key] as AnySchema, corpus(`${name}.${key}`, oldSchema));
      totalCases += r.count;
      totalAccepted += r.accepted;
      totalNonPlain += r.nonPlain;
      expect(r.mismatches).toEqual([]);
      expect(r.count).toBeGreaterThan(nested.length);
    });
  }
});

describe("zod 4 parity: the parse helpers", () => {
  /** One text at a time: the boundary strings make the texts too large to hold all at once. */
  function* texts(inputs: Iterable<Case>): Generator<string> {
    yield* ["", "not json", "null", "{", "[]", "\ufeff{}", '{"type":"voice_stop"}', '{"type":"voice_stop","__proto__":{"x":1}}'];
    for (const c of inputs) {
      const s = JSON.stringify(c.input);
      if (s !== undefined) yield s;
    }
  }

  test("parseEnvelope classifies every case the same (kind, unknown type, parsed message)", () => {
    type Parsed = ReturnType<typeof nextProtocol.parseEnvelope> | ReturnType<typeof oldProtocol.parseEnvelope>;
    const agree = (a: Parsed, b: Parsed): boolean =>
      a.kind === b.kind && (a.kind !== "ok" || sameValue(a.message, (b as { message: unknown }).message)) && (a.kind !== "unknown" || a.type === (b as { type?: string }).type);
    let count = 0;
    const mismatches: string[] = [];
    for (const c of corpus("parseEnvelope", oldProtocol.Envelope as AnySchema)) {
      count++;
      const a = oldProtocol.parseEnvelope(c.input);
      const b = nextProtocol.parseEnvelope(c.input);
      if (!agree(a, b) && !hasNonPlainObject(c.input) && mismatches.length < 20) mismatches.push(`${c.label}: zod3 ${a.kind} | zod4 ${b.kind}`);
    }
    expect(mismatches).toEqual([]);
    expect(count).toBeGreaterThan(1000);
  });

  // One test per side: together they outgrow the default per-test time on a slow runner.
  for (const side of ["Client", "Server"] as const) {
    test(`parseClientMessage and parseServerMessage return the same value for every ${side} text frame`, () => {
      const mismatches: string[] = [];
      for (const t of texts(corpus(`parse${side}Message`, oldVoice[`${side}Message`] as AnySchema))) {
        const pairs: [unknown, unknown][] = [
          [oldVoice.parseClientMessage(t), nextVoice.parseClientMessage(t)],
          [oldVoice.parseServerMessage(t), nextVoice.parseServerMessage(t)],
        ];
        for (const [a, b] of pairs) if (!sameValue(a, b) && mismatches.length < 20) mismatches.push(t.slice(0, 200));
      }
      expect(mismatches).toEqual([]);
    });
  }

  test("the corpus is large and holds both accepted and rejected cases", () => {
    // Runs last in this file: the per-schema tests above add to these totals.
    expect(totalCases).toBeGreaterThan(5000);
    expect(totalAccepted).toBeGreaterThan(500);
    expect(totalCases - totalAccepted).toBeGreaterThan(5000);
    // Non-JSON inputs (a Date or Map carrying the right keys, a class instance as a record) are the
    // one known class of disagreement; it cannot come off the wire. Printed so a run shows its size.
    console.info(`[zod4-parity] ${totalCases} cases, ${totalAccepted} accepted, ${totalNonPlain} non-JSON disagreements`);
  });
});
