import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATALOG, CatalogEntry, RAW_CATALOG, buildCatalogConnector, catalogView, checkDirectory, findCatalogEntry } from "./catalog.js";
import { ENGINE_EXAMPLES_SERVER_PATH } from "./examples/engine-examples-server.js";
import { AddConnectorBody } from "./types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "catalog-"));
  dirs.push(d);
  return d;
}

const entry = (id: string) => {
  const e = findCatalogEntry(id);
  if (!e) throw new Error(`no catalog entry ${id}`);
  return e;
};

test("the catalog parses at load, has 10–20 entries, unique ids and names, https docs", () => {
  expect(CATALOG.length).toBe(RAW_CATALOG.length);
  expect(CATALOG.length).toBeGreaterThanOrEqual(10);
  expect(CATALOG.length).toBeLessThanOrEqual(20);
  expect(new Set(CATALOG.map((e) => e.id)).size).toBe(CATALOG.length);
  expect(new Set(CATALOG.map((e) => e.name)).size).toBe(CATALOG.length);
  for (const e of CATALOG) {
    expect(CatalogEntry.safeParse(e).success).toBe(true);
    expect(e.docs_url.startsWith("https://")).toBe(true);
  }
});

test("every entry with no required input builds a body the normal add schema accepts", () => {
  for (const e of CATALOG) {
    const needsSecret = e.auth.type === "api-key" && e.auth.secrets.some((s) => !s.optional);
    if (e.params.length > 0 || needsSecret) continue;
    const r = buildCatalogConnector(e, {});
    expect([e.id, r.ok]).toEqual([e.id, true]);
    if (r.ok) expect(AddConnectorBody.safeParse(r.body).success).toBe(true);
  }
});

const http = (url: string) => ({ type: "http" as const, url });
const stdio = (command: string, ...args: string[]) => ({ type: "stdio" as const, command, args });
const REVIEWED_TRANSPORTS: Record<string, CatalogEntry["transport"]> = {
  github: http("https://api.githubcopilot.com/mcp/"),
  notion: http("https://mcp.notion.com/mcp"),
  linear: http("https://mcp.linear.app/mcp"),
  atlassian: http("https://mcp.atlassian.com/v2/mcp"),
  sentry: http("https://mcp.sentry.dev/mcp"),
  stripe: http("https://mcp.stripe.com"),
  "hugging-face": http("https://huggingface.co/mcp"),
  "cloudflare-docs": http("https://docs.mcp.cloudflare.com/mcp"),
  filesystem: stdio("npx", "-y", "@modelcontextprotocol/server-filesystem", "{{FOLDER}}"),
  "knowledge-graph": stdio("npx", "-y", "@modelcontextprotocol/server-memory"),
  "sequential-thinking": stdio("npx", "-y", "@modelcontextprotocol/server-sequential-thinking"),
  fetch: stdio("uvx", "mcp-server-fetch"),
  time: stdio("uvx", "mcp-server-time"),
  git: stdio("uvx", "mcp-server-git", "--repository", "{{REPOSITORY}}"),
  "brave-search": stdio("npx", "-y", "@brave/brave-search-mcp-server", "--transport", "stdio"),
  "engine-examples": { ...stdio(process.execPath, ENGINE_EXAMPLES_SERVER_PATH), display: { command: "bun (built in)", args: ["engine-examples"] } },
};
const REVIEWED_SECRET_TARGETS = {
  github: [{ type: "header", header: "Authorization", prefix: "Bearer " }],
  "hugging-face": [{ type: "header", header: "Authorization", prefix: "Bearer " }],
  "brave-search": [{ type: "env", env: "BRAVE_API_KEY" }],
};

test("only sources reviewed as an official vendor or modelcontextprotocol server are in the catalog, with nothing else that changes what runs", () => {
  expect(Object.fromEntries(CATALOG.map((e) => [e.id, e.transport]))).toEqual(REVIEWED_TRANSPORTS);
  const targets = CATALOG.flatMap((e) => (e.auth.type === "api-key" ? [[e.id, e.auth.secrets.map((s) => s.target)]] : []));
  expect(Object.fromEntries(targets)).toEqual(REVIEWED_SECRET_TARGETS);
});

test("oauth entries are https remote servers; local entries never use a shell", () => {
  const oauth = CATALOG.filter((e) => e.auth.type === "oauth");
  const local = CATALOG.flatMap((e) => (e.transport.type === "stdio" ? [e.transport] : []));
  expect(oauth.length).toBeGreaterThan(0);
  expect(local.length).toBeGreaterThan(0);
  for (const e of oauth) expect(e.transport.type === "http" ? new URL(e.transport.url).protocol : e.transport.type).toBe("https:");
  for (const transport of local) {
    expect(["npx", "uvx", process.execPath]).toContain(transport.command);
    for (const sh of ["sh", "bash", "zsh", "/bin/sh", "-c"]) expect(transport.args).not.toContain(sh);
  }
});

test("Engine examples runs the daemon's own bun on the shipped example server", () => {
  const e = entry("engine-examples");
  expect(e.transport).toEqual({
    type: "stdio",
    command: process.execPath,
    args: [ENGINE_EXAMPLES_SERVER_PATH],
    display: { command: "bun (built in)", args: ["engine-examples"] },
  });
  expect(e.auth).toEqual({ type: "none" });
  const built = buildCatalogConnector(e, {});
  expect(built.ok && built.body.transport).toEqual({ type: "stdio", command: process.execPath, args: [ENGINE_EXAMPLES_SERVER_PATH], env: {} });
});

test("catalogView: Engine examples shows a display command, never the absolute local paths", () => {
  const v = catalogView(entry("engine-examples"), null);
  expect(v.transport).toEqual({ type: "stdio", command: "bun (built in)", args: ["engine-examples"] });
  const json = JSON.stringify(v);
  expect(json).not.toContain(process.execPath);
  expect(json).not.toContain(ENGINE_EXAMPLES_SERVER_PATH);
});

const BASE_ENTRY = { id: "x", name: "X", description: "d", category: "utilities", params: [], auth: { type: "none" }, docs_url: "https://example.com" };
const HTTPS_ENTRY = { type: "http", url: "https://example.com/mcp" };
const DIR_PARAM = { name: "DIR", label: "D", kind: "directory" };

test("the schema takes the entry that every broken one below starts from", () => {
  expect(CatalogEntry.safeParse({ ...BASE_ENTRY, transport: HTTPS_ENTRY }).success).toBe(true);
});

test.each<[string, unknown]>([
  ["a server address without TLS", { ...BASE_ENTRY, transport: { type: "http", url: "http://example.com/mcp" } }],
  ["a server address with a query", { ...BASE_ENTRY, transport: { type: "http", url: "https://example.com/mcp?x=1" } }],
  ["OAuth for a local program", { ...BASE_ENTRY, auth: { type: "oauth" }, transport: { type: "stdio", command: "npx", args: [] } }],
  ["a placeholder without its param", { ...BASE_ENTRY, transport: { type: "stdio", command: "npx", args: ["{{DIR}}"] } }],
  ["a placeholder inside a longer argument", { ...BASE_ENTRY, transport: { type: "stdio", command: "npx", args: ["--root={{DIR}}"] }, params: [DIR_PARAM] }],
  ["a param no argument uses", { ...BASE_ENTRY, transport: { type: "stdio", command: "npx", args: [] }, params: [DIR_PARAM] }],
  ["an id with spaces and capitals", { ...BASE_ENTRY, id: "Bad Id", transport: HTTPS_ENTRY }],
  ["a documentation link without TLS", { ...BASE_ENTRY, docs_url: "http://example.com", transport: HTTPS_ENTRY }],
  [
    "a secret put into PATH",
    {
      ...BASE_ENTRY,
      transport: { type: "stdio", command: "npx", args: [] },
      auth: { type: "api-key", secrets: [{ name: "K", label: "K", optional: false, target: { type: "env", env: "PATH" } }] },
    },
  ],
  ["an unknown field", { ...BASE_ENTRY, transport: HTTPS_ENTRY, extra: true }],
])("the schema rejects %s", (_name, broken) => {
  expect(CatalogEntry.safeParse(broken).success).toBe(false);
});

test("directory params: absolute, existing folder, normalised; anything else is refused", () => {
  const dir = tempDir();
  const file = join(dir, "f.txt");
  writeFileSync(file, "x");
  expect(checkDirectory(`${dir}/`)).toEqual({ ok: true, path: dir });
  expect(checkDirectory(`${dir}/sub/..`)).toEqual({ ok: true, path: dir });
  for (const v of ["", "relative/path", "~/Documents", file, join(dir, "missing"), `${dir}\n--evil`, `${dir}\u0000`]) {
    expect(checkDirectory(v).ok).toBe(false);
  }
});

test("directory params: an existing folder with a control character in its name is refused", () => {
  const dir = join(tempDir(), "docs\n--evil");
  mkdirSync(dir);
  expect(checkDirectory(dir)).toEqual({ ok: false, message: "contains control characters" });
});

test("a value the normal add schema would refuse is refused here too", () => {
  const longest = "k".repeat(16_384);
  expect(buildCatalogConnector(entry("brave-search"), { secrets: { BRAVE_API_KEY: longest } }).ok).toBe(true);
  expect(buildCatalogConnector(entry("hugging-face"), { secrets: { HF_TOKEN: longest } }).ok).toBe(false);
});

test("filesystem: the folder replaces the whole placeholder argument", () => {
  const dir = tempDir();
  const r = buildCatalogConnector(entry("filesystem"), { params: { FOLDER: dir } });
  expect(r).toEqual({
    ok: true,
    body: { name: "Files (one folder)", transport: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", dir], env: {} } },
  });
});

test("bad input is refused with a reason: missing / unknown / relative params, missing / unknown secrets", () => {
  const dir = tempDir();
  const fail = (id: string, input: Parameters<typeof buildCatalogConnector>[1]) => {
    const r = buildCatalogConnector(entry(id), input);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.message;
  };
  expect(fail("filesystem", {})).toContain("required");
  expect(fail("filesystem", { params: { FOLDER: "docs" } })).toContain("absolute");
  expect(fail("filesystem", { params: { FOLDER: dir, OTHER: dir } })).toContain("unknown param");
  expect(fail("filesystem", { params: { FOLDER: dir }, secrets: { X: "y" } })).toContain("unknown secret");
  expect(fail("brave-search", {})).toContain("required");
  expect(fail("brave-search", { secrets: { BRAVE_API_KEY: "   " } })).toContain("required");
  expect(fail("brave-search", { secrets: { BRAVE_API_KEY: "a\r\nX-Evil: 1" } })).toContain("control characters");
  expect(fail("github", { params: { FOLDER: dir } })).toContain("unknown param");
});

test("secrets land in env (stdio) or a prefixed header (http); optional secrets may be left out", () => {
  expect(buildCatalogConnector(entry("brave-search"), { secrets: { BRAVE_API_KEY: "sk-ant-test-brave" } })).toEqual({
    ok: true,
    body: {
      name: "Brave Search",
      transport: { type: "stdio", command: "npx", args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"], env: { BRAVE_API_KEY: "sk-ant-test-brave" } },
    },
  });
  expect(buildCatalogConnector(entry("hugging-face"), { secrets: { HF_TOKEN: "hf_test_123" } })).toEqual({
    ok: true,
    body: { name: "Hugging Face", transport: { type: "http", url: "https://huggingface.co/mcp", headers: { Authorization: "Bearer hf_test_123" } } },
  });
  expect(buildCatalogConnector(entry("hugging-face"), {})).toEqual({
    ok: true,
    body: { name: "Hugging Face", transport: { type: "http", url: "https://huggingface.co/mcp", headers: {} } },
  });
});

test("catalogView never exposes where a secret goes, only what to ask for", () => {
  const v = catalogView(entry("brave-search"), null);
  expect(v.auth).toEqual({ type: "api-key", secrets: [{ name: "BRAVE_API_KEY", label: "Brave Search API key", optional: false, help_url: "https://brave.com/search/api/" }] });
  expect(v.added_id).toBeNull();
  expect(catalogView(entry("github"), "github").added_id).toBe("github");
});
