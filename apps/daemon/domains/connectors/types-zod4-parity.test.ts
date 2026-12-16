/**
 * Parity proof for the move of the connector schemas (types.ts) from zod 3 to zod 4: the zod 3 copy
 * (types-zod3.test-util.ts) and the shipped schemas accept and reject the same inputs, produce the
 * same parsed value, and, through zod3Issues, report the same issues (messages, paths, order); the
 * first one is returned in HTTP 400 bodies and shown in Settings. Two known exceptions, counted and
 * printed: inputs JSON cannot carry (see hasNonPlainObject), and the element issues of an over-long
 * array, which zod 4 does not list after the length issue (same first issue, same rejection).
 * Corpus: the seeds below, every value nested in them, and seeded mutations of each
 * (test-setup/schema-parity.ts). Every schema's structure (zod3Tree, zod4Tree) is also compared.
 */
import { describe, expect, test } from "bun:test";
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
import * as next from "./types.js";
import * as old from "./types-zod3.test-util.js";
import { zod3Issues } from "./zod3-compat.js";

/** What JSON.parse makes of `{"__proto__": ...}`: an own key, not a prototype. */
const withProtoKey = (obj: Record<string, unknown>, value: unknown): Record<string, unknown> =>
  JSON.parse(JSON.stringify(obj).replace(/^\{/, `{"__proto__":${JSON.stringify(value)},`)) as Record<string, unknown>;

const SEEDS: unknown[] = [
  { name: "Remote", transport: { type: "http", url: "http://127.0.0.1:4000/mcp" } },
  { name: "Keyed", transport: { type: "http", url: "https://mcp.example.com/mcp", headers: { "X-Api-Key": "test-value", Authorization: "Bearer test-value" } } },
  { name: "Files", transport: { type: "stdio", command: "npx", args: ["-y", "server", "/tmp/folder"], env: {} } },
  { name: " Padded ", transport: { type: "stdio", command: "bun", args: ["server.ts"], env: { FIXTURE_KEY: "test-value", NODE_ENV: "production" } } },
  { name: "Bare", transport: { type: "stdio", command: "x" } },
  { tools: { get_weather: "off", delete_file: "ask" } },
  { enabled: false, tools: { constructor: "auto", toString: "off" } },
  {},
  {
    version: 1,
    connectors: [
      {
        id: "my-work",
        name: "My work",
        enabled: true,
        source: "manual",
        transport: { type: "stdio", command: "npx", args: ["-y", "server"], env: { TOKEN: { $secret: "connector.my-work.env.TOKEN" }, NODE_ENV: "production" }, cwd: "/tmp" },
        tools: { a: "auto", b: "off" },
      },
      {
        id: "remote",
        name: "Remote",
        enabled: false,
        source: "claude-desktop",
        transport: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: { $secret: "connector.remote.header.Authorization" } }, oauth: true },
        tools: withProtoKey({ other: "off" }, "auto"),
      },
    ],
  },
  { version: 1, connectors: [] },
];

type Schema = { safeParse(input: unknown): { success: boolean; data?: unknown; error?: { issues: readonly { message: string; path: readonly PropertyKey[] }[] } } };

const isSchema = (v: unknown): v is Schema => v !== null && typeof v === "object" && typeof (v as { safeParse?: unknown }).safeParse === "function";
const schemaNames = Object.keys(old).filter((k) => isSchema((old as Record<string, unknown>)[k])).sort();

const nested: unknown[] = [];
{
  const seen = new Set<string>();
  const walk = (v: unknown): void => {
    const key = canon(v);
    if (!seen.has(key)) {
      seen.add(key);
      nested.push(v);
    }
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  SEEDS.forEach(walk);
}
const words = wordsOf(SEEDS);

const oldModule = old as Record<string, unknown>;
const nextModule = next as Record<string, unknown>;

/** Every key name in the seeds and in either major's schemas: each is added to every object. */
const keys = keysOf(
  SEEDS,
  schemaNames.flatMap((k) => [...treeKeys(zod3Tree(oldModule[k])), ...treeKeys(zod4Tree(nextModule[k]))]),
);

function* corpus(oldSchema: Schema, salt: number): Generator<Case> {
  for (const [i, v] of nested.entries()) yield { label: `value ${i}`, input: v };
  const rand = seeded(0xc0ffee ^ salt);
  for (const [i, seed] of nested.filter((v) => oldSchema.safeParse(v).success).entries()) {
    for (const c of mutations(seed, words, keys)) yield { label: `seed ${i} ${c.label}`, input: c.input };
    for (const c of compoundMutations(seed, words, rand, 60, keys)) yield { label: `seed ${i} ${c.label}`, input: c.input };
  }
}

type Result = ReturnType<Schema["safeParse"]>;

/** Paths and messages of a failed parse, in order. */
const issueList = (r: Result): string[] => (r.error?.issues ?? []).map((i) => `${i.path.map(String).join(".")}: ${i.message}`);
const issuesOf = (r: Result): string => issueList(r).join(" / ");

/**
 * zod 4's issue list for an array over its `.max()` stops at the length issue; zod 3 went on with
 * the element issues. Same first issue (the one that leaves the process), shorter list.
 */
function stopsAtLongArray(zod3: Result, zod4: Result): boolean {
  const a = issueList(zod3);
  const b = issueList(zod4);
  const last = b[b.length - 1] ?? "";
  return b.length > 0 && b.length < a.length && b.every((x, i) => x === a[i]) && / Array must contain at most \d+ element\(s\)$/.test(last);
}

describe("connector schemas on zod 4: parity with zod 3", () => {
  test("the same schema exports as the zod 3 copy", () => {
    const nextNames = Object.keys(next).filter((k) => isSchema((next as Record<string, unknown>)[k])).sort();
    expect(nextNames).toEqual(schemaNames);
  });

  test("every schema has the zod 3 copy's structure (keys, optionality, unknown-key mode, options, checks)", () => {
    const differ = schemaNames.filter((key) => canon(zod4Tree(nextModule[key])) !== canon(zod3Tree(oldModule[key])));
    for (const key of differ) expect({ key, tree: zod4Tree(nextModule[key]) }).toEqual({ key, tree: zod3Tree(oldModule[key]) });
    expect(differ).toEqual([]);
  });

  test("no zod 4 string length check counts code points (a native .max(), or a .min() over 1)", () => {
    const counted = schemaNames.flatMap((key) => treeStrings(zod4Tree(nextModule[key])).filter((s) => s.endsWith(" code-points")).map((s) => `${key}: ${s}`));
    expect(counted).toEqual([]);
  });

  test("every length limit in the schemas is one the corpus probes around", () => {
    const limits = schemaNames.flatMap((key) => [...treeLimits(zod3Tree(oldModule[key])), ...treeLimits(zod4Tree(nextModule[key]))]);
    expect(limits.length).toBeGreaterThan(0);
    expect(limits.filter((n) => !LENGTH_LIMITS.includes(n))).toEqual([]);
    const keyLimits = schemaNames.flatMap((key) => [...treeKeyLimits(zod3Tree(oldModule[key])), ...treeKeyLimits(zod4Tree(nextModule[key]))]);
    expect(keyLimits.filter((n) => !KEY_LIMITS.includes(n))).toEqual([]);
  });

  let total = 0;
  let nonPlain = 0;
  let longArrays = 0;
  for (const [n, key] of schemaNames.entries()) {
    test(`${key}: same accept/reject, same output, same issues (messages, paths, order)`, () => {
      const a = (old as Record<string, unknown>)[key] as Schema;
      const b = zod3Issues((next as Record<string, unknown>)[key] as Parameters<typeof zod3Issues>[0]) as Schema;
      const mismatches: string[] = [];
      let count = 0;
      for (const c of corpus(a, n)) {
        count++;
        const ra = a.safeParse(c.input);
        const rb = b.safeParse(c.input);
        const agree = ra.success === rb.success && (ra.success ? sameValue(ra.data, rb.data) : issuesOf(ra) === issuesOf(rb));
        if (agree) continue;
        if (!ra.success && !rb.success && stopsAtLongArray(ra, rb)) longArrays++;
        else if (hasNonPlainObject(c.input)) nonPlain++;
        else if (mismatches.length < 20) {
          mismatches.push(`${c.label}: zod3 ${ra.success ? canon(ra.data).slice(0, 160) : issuesOf(ra)} | zod4 ${rb.success ? canon(rb.data).slice(0, 160) : issuesOf(rb)}`);
        }
      }
      total += count;
      expect(mismatches).toEqual([]);
      expect(count).toBeGreaterThan(nested.length);
    });
  }

  test("the corpus is large", () => {
    expect(total).toBeGreaterThan(5000);
    // Non-JSON inputs (a Date carrying the right keys, a class instance as a record) are the one
    // known class of disagreement; JSON.parse cannot make them. Printed so a run shows its size.
    console.info(`[connectors zod4-parity] ${total} cases, ${nonPlain} non-JSON disagreements, ${longArrays} lists cut at an over-long array`);
  });
});
