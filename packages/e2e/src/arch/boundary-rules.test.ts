import { describe, expect, test } from "bun:test";
import { buildGraph, type SourceText } from "./graph.js";
import type { Layout } from "./layout.js";
import { r13DomainToApp, r14VendorNames, r15SchemaMirror, r16Manifest, r19HeldOpeners } from "./boundary-rules.js";

const fixtureLayout: Layout = {
  daemonRoot: "d/domains",
  domains: ["a", "b"],
  nonDomains: [],
  overlayApp: "o",
  daemonPackage: "d",
  contracts: ["c"],
  adapters: ["d/domains/a/adapters"],
  vendorListFolders: ["tools/arch"],
  sourceRoots: ["d", "o", "c", "tools"],
  scanRootFiles: false,
  generatedDirs: [],
  allowedDocs: [],
  allowedDocFolders: [],
  allowedDocTrees: [],
  rulesDoc: "RULES.md",
  rulesDocMaxLines: 80,
  rootTsconfig: "tsconfig.json",
  overlayTsconfig: "o/tsconfig.json",
  testRoots: ["d"],
};

function graphOf(files: Record<string, string>) {
  const sources: SourceText[] = Object.entries(files).map(([path, text]) => ({ path, text }));
  return buildGraph(sources, []);
}

const keys = (vs: { key: string }[]): string[] => vs.map((v) => v.key).sort();

describe("R13 domain to app", () => {
  const graph = graphOf({
    "d/src/lifecycle.ts": "export const x = 1;",
    "d/scripts/tool.ts": "export const t = 1;",
    "d/domains/a/index.ts": 'import { x } from "../../src/lifecycle.js"; export { x };',
    "d/domains/a/uses-script.ts": 'import { t } from "../../scripts/tool.js"; export { t };',
    "d/domains/a/ok.ts": 'import { y } from "../b/index.js"; export { y };',
    "d/domains/b/index.ts": "export const y = 2;",
    "d/domains/b/boot.daemon.test.ts": 'import { x } from "../../src/lifecycle.js"; void x;',
    "d/src/compose.ts": 'import { y } from "../domains/b/index.js"; export { y };',
  });

  test("a domain file importing an app file outside the domains is reported; tests and downward edges are not", () => {
    expect(keys(r13DomainToApp(graph, fixtureLayout))).toEqual([
      "d/domains/a/index.ts -> d/src/lifecycle.ts",
      "d/domains/a/uses-script.ts -> d/scripts/tool.ts",
    ]);
  });

  test("the message names the domain and the fix", () => {
    const [first] = r13DomainToApp(graph, fixtureLayout);
    expect(first?.message).toContain('in domain "a" imports the app file d/src/lifecycle.ts');
    expect(first?.message).toContain("pass it in from the composition root");
  });
});

describe("R14 vendor names", () => {
  const graph = graphOf({
    "d/domains/b/client.ts": 'export class OpenAiClient { model = "claude-x"; }',
    "d/domains/b/comment-only.ts": "// works like ChatGPT does\n/* gemini */\nexport const plain = 1;",
    "d/domains/b/template.ts": "export const url = (h: string) => `https://${h}/ollama/api`;",
    "o/src/view.tsx": "export const v = <span>Qwen voice</span>;",
    "d/domains/a/adapters/anthropic.ts": 'export const name = "anthropic";',
    "tools/arch/list.ts": 'export const all = ["mistral"];',
    "d/domains/b/client.test.ts": 'export const t = "deepseek";',
    "d/domains/b/neutral.ts": 'export const provider = "local";',
  });

  test("names in identifiers, strings, templates and JSX text count; comments, adapters, the checker and tests do not", () => {
    expect(keys(r14VendorNames(graph, fixtureLayout))).toEqual([
      "d/domains/b/client.ts claude",
      "d/domains/b/client.ts openai",
      "d/domains/b/template.ts ollama",
      "o/src/view.tsx qwen",
    ]);
  });

  test("one entry per vendor, so a baselined file cannot pick up a new vendor unnoticed", () => {
    const more = graphOf({ "d/domains/b/client.ts": 'export class OpenAiClient { model = "claude-x"; g = "gemini"; }' });
    expect(keys(r14VendorNames(more, fixtureLayout))).toContain("d/domains/b/client.ts gemini");
  });
});

describe("R15 schema mirror", () => {
  const graph = graphOf({
    "c/src/wire.ts": 'import { z } from "zod"; export const Item = z.object({ id: z.string(), name: z.string(), size: z.number() }); export const Pair = z.object({ a: z.string(), b: z.string() });',
    "d/domains/a/mirror.ts": "export interface ItemView { size: number; id: string; name: string }",
    "d/domains/a/zod-mirror.ts": 'import { z } from "zod"; const Copy = z.object({ name: z.string(), id: z.string(), size: z.number() }); export { Copy };',
    "d/domains/a/type-mirror.ts": "export type ItemRow = { id: string; name: string; size: number };",
    "d/domains/a/extra-key.ts": "export interface Bigger { id: string; name: string; size: number; more: boolean }",
    "d/domains/a/spread.ts": 'import { z } from "zod"; const base = {}; export const S = z.object({ ...base, id: z.string(), name: z.string(), size: z.number() });',
    "d/domains/a/extends.ts": "interface Base { x: number } export interface Ext extends Base { id: string; name: string; size: number }",
    "d/domains/a/small.ts": "export interface P { a: string; b: string }",
    "d/domains/a/mirror.test.ts": "export interface T { id: string; name: string; size: number }",
  });

  test("an interface, object type or z.object with exactly a contracts schema's keys is a mirror; partial or unknown shapes are not", () => {
    expect(keys(r15SchemaMirror(graph, fixtureLayout))).toEqual([
      "d/domains/a/mirror.ts {id,name,size}",
      "d/domains/a/type-mirror.ts {id,name,size}",
      "d/domains/a/zod-mirror.ts {id,name,size}",
    ]);
  });

  test("the message names both sides", () => {
    const found = r15SchemaMirror(graph, fixtureLayout).find((v) => v.key.startsWith("d/domains/a/mirror.ts"));
    expect(found?.message).toContain("ItemView");
    expect(found?.message).toContain("c/src/wire.ts (Item)");
  });

  test("a shape in the contracts package itself is never a mirror", () => {
    const own = graphOf({
      "c/src/wire.ts": 'import { z } from "zod"; export const Item = z.object({ id: z.string(), name: z.string(), size: z.number() });',
      "c/src/types.ts": "export interface Item { id: string; name: string; size: number }",
    });
    expect(r15SchemaMirror(own, fixtureLayout)).toEqual([]);
  });
});

describe("R16 manifest", () => {
  const graph = graphOf({
    "d/domains/a/index.ts": 'import { y } from "../b/index.js"; export { y };',
    "d/domains/a/only-test.test.ts": 'import { z } from "../c/index.js"; void z;',
    "d/domains/b/index.ts": "export const y = 2;",
  });
  const manifest = (id: string, uses: string[], extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ id, kind: "feature", summary: "Does one thing.", uses, ...extra });
  const run = (a: string | null, b: string | null) => keys(r16Manifest(graph, fixtureLayout, new Map([["a", a], ["b", b]])));

  test("matching manifests pass; test imports do not count as uses", () => {
    expect(run(manifest("a", ["b"]), manifest("b", []))).toEqual([]);
  });

  test("a missing, broken, off-schema, misnamed or drifted manifest is reported", () => {
    expect(run(null, "{")).toEqual(["d/domains/a/manifest.json missing", "d/domains/b/manifest.json json"]);
    expect(run(manifest("a", ["b"], { owner: "x" }), manifest("b", [], { kind: "plugin" }))).toEqual([
      "d/domains/a/manifest.json schema",
      "d/domains/b/manifest.json schema",
    ]);
    expect(run(manifest("x", []), manifest("b", ["a"]))).toEqual([
      "d/domains/a/manifest.json id",
      "d/domains/a/manifest.json uses",
      "d/domains/b/manifest.json uses",
    ]);
  });

  test("the missing-manifest message carries a ready manifest with the real uses", () => {
    const [v] = r16Manifest(graph, fixtureLayout, new Map([["a", null], ["b", manifest("b", [])]]));
    expect(v?.message).toContain('"uses": ["b"]');
  });
});

describe("R19 held opens", () => {
  const graph = graphOf({
    "d/domains/a/named.ts": 'import { readdirSync as list } from "node:fs"; export const v = list("/x");',
    "d/domains/a/whole.ts": 'import * as fs from "node:fs"; export const v = fs.readFileSync("/x");',
    "d/domains/a/element.ts": 'import fs from "node:fs"; export const v = fs["openSync"]("/x", "r");',
    "d/domains/a/required.ts": 'const { realpathSync } = require("node:fs"); export { realpathSync };',
    "d/domains/a/kernel.ts": 'import { readText, listFolder as list } from "@agentic/kernel"; export const v = [readText("/x"), list("/x")];',
    "d/domains/a/namespace.ts": 'import * as kernel from "@agentic/kernel"; export const v = kernel.readText("/x");',
    "d/domains/a/taken.ts": 'const { listFiles: l } = await import("@agentic/kernel"); export const v = l("/x");',
    "k/src/again.ts": 'export { readText } from "./files.js";',
    "d/domains/a/ok.ts": 'import { lstatSync } from "node:fs"; import { readTextAsync, realPath } from "@agentic/kernel"; const readText = 1; export const v = [lstatSync, readTextAsync, realPath, readText];',
    "d/domains/a/exempt.test.ts": 'import { readFileSync } from "node:fs"; void readFileSync;',
    "o/build.ts": 'import { readFileSync } from "node:fs"; void readFileSync;',
  });

  test("each spelling of an open on the main thread in the daemon or the kernel is reported once per file and name", () => {
    expect(keys(r19HeldOpeners(graph, { ...fixtureLayout, kernel: "k" }))).toEqual([
      "d/domains/a/element.ts openSync",
      "d/domains/a/kernel.ts listFolder",
      "d/domains/a/kernel.ts readText",
      "d/domains/a/named.ts readdirSync",
      "d/domains/a/namespace.ts readText",
      "d/domains/a/required.ts realpathSync",
      "d/domains/a/taken.ts listFiles",
      "d/domains/a/whole.ts readFileSync",
      "k/src/again.ts readText",
    ]);
  });

  test("the message names the ways that do not hold the daemon", () => {
    expect(r19HeldOpeners(graph, fixtureLayout)[0]?.message).toContain("use readUserFile, listUserFolder or replaceUserFile");
  });
});
