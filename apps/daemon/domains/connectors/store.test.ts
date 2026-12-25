import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorStore, CONNECTORS_FILENAME } from "./store.js";
import { createKeychainConnectorSecrets, createMemoryConnectorSecrets } from "./secrets.js";
import { deriveConnectorId, qualifyToolName } from "./naming.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connectors-store-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const FAKE_KEY = "sk-ant-test-not-a-real-key";

test("add(stdio): secret env values go to the Keychain, the file holds only refs, mode 0600", async () => {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  const r = await store.add({
    name: "My GitHub (work)",
    transport: { type: "stdio", command: "npx", args: ["-y", "server"], env: { GITHUB_TOKEN: FAKE_KEY, NODE_ENV: "production" } },
  });
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.record.id).toBe("my-github-work");
  const raw = readFileSync(join(dir, CONNECTORS_FILENAME), "utf8");
  expect(raw).not.toContain(FAKE_KEY);
  expect(raw).toContain('"$secret": "connector.my-github-work.env.GITHUB_TOKEN"');
  expect(raw).toContain('"NODE_ENV": "production"');
  expect(statSync(join(dir, CONNECTORS_FILENAME)).mode & 0o777).toBe(0o600);
  expect(secrets.get("connector.my-github-work.env.GITHUB_TOKEN")).toBe(FAKE_KEY);
  const again = new ConnectorStore({ dataDir: dir, secrets });
  expect(again.list().map((c) => c.id)).toEqual(["my-github-work"]);
  const t = again.get("my-github-work")!.transport;
  expect(t.type).toBe("stdio");
  expect(again.resolveValues(t.type === "stdio" ? t.env : {})).toEqual({ ok: true, values: { GITHUB_TOKEN: FAKE_KEY, NODE_ENV: "production" } });
});

test("add(http): header values go to the Keychain; non-https non-loopback URLs are refused", async () => {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  const bad = await store.add({ name: "x", transport: { type: "http", url: "http://example.com/mcp" } });
  expect(bad).toMatchObject({ ok: false, error: "bad_request" });
  const local = await store.add({ name: "local", transport: { type: "http", url: "http://127.0.0.1:9000/mcp" } });
  expect(local.ok).toBe(true);
  const r = await store.add({ name: "remote", transport: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: `Bearer ${FAKE_KEY}` } } });
  expect(r.ok).toBe(true);
  expect(readFileSync(join(dir, CONNECTORS_FILENAME), "utf8")).not.toContain(FAKE_KEY);
  expect(secrets.get("connector.remote.header.Authorization")).toBe(`Bearer ${FAKE_KEY}`);
});

test("a failing Keychain write keeps nothing (no file entry, no partial secrets)", async () => {
  const secrets = createMemoryConnectorSecrets();
  let calls = 0;
  const flaky = { ...secrets, set: async (a: string, v: string) => (++calls === 2 ? false : secrets.set(a, v)) };
  const store = new ConnectorStore({ dataDir: dir, secrets: flaky });
  const r = await store.add({ name: "s", transport: { type: "stdio", command: "x", env: { A_KEY: "1", B_KEY: "2" } } });
  expect(r).toMatchObject({ ok: false, error: "secret_store_failed" });
  expect(store.list()).toHaveLength(0);
  expect(secrets.dump().size).toBe(0);
});

test("remove() deletes the record and every Keychain account of that connector", async () => {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  await store.add({ name: "s", transport: { type: "stdio", command: "x", env: { A_KEY: "1" } } });
  await secrets.set("connector.s.oauth", "{}");
  expect(await store.remove("s")).toBe(true);
  expect(store.list()).toHaveLength(0);
  expect(secrets.dump().size).toBe(0);
  expect(await store.remove("s")).toBe(false);
});

test("remove() that cannot be saved keeps the connector, its instance and its key", async () => {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  await store.add({ name: "a", transport: { type: "stdio", command: "x", env: { A_KEY: "1" } } });
  await store.add({ name: "b", transport: { type: "stdio", command: "x" } });
  const instance = store.instanceOf("a");
  const file = join(dir, CONNECTORS_FILENAME);
  rmSync(file);
  mkdirSync(join(file, "in-the-way"), { recursive: true });
  await expect(store.remove("a")).rejects.toThrow();
  expect(store.list().map((c) => c.id)).toEqual(["a", "b"]);
  expect(store.instanceOf("a")).toBe(instance);
  expect(secrets.get("connector.a.env.A_KEY")).toBe("1");
  rmSync(file, { recursive: true });
  expect(await store.remove("a")).toBe(true);
  expect(secrets.dump().size).toBe(0);
});

test("a connectors.json that fails to parse is moved aside and the store starts empty", () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    writeFileSync(join(dir, CONNECTORS_FILENAME), JSON.stringify({ version: 1, connectors: [{ id: "BAD ID" }] }));
    const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
    expect(store.list()).toEqual([]);
    expect(readdirSync(dir).some((f) => f.startsWith(`${CONNECTORS_FILENAME}.bad-`))).toBe(true);
    writeFileSync(join(dir, CONNECTORS_FILENAME), "{not json");
    expect(new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() }).list()).toEqual([]);
  } finally {
    err.mockRestore();
  }
});

test("update() merges tool policies and toggles enabled", async () => {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add({ name: "s", transport: { type: "stdio", command: "x" } });
  store.update("s", { tools: { a: "auto" } });
  const c = store.update("s", { enabled: false, tools: { b: "off" } });
  expect(c).toMatchObject({ enabled: false, tools: { a: "auto", b: "off" } });
  expect(store.update("nope", {})).toBeUndefined();
});

function writeClaudeConfig(): string {
  const p = join(dir, "claude_desktop_config.json");
  writeFileSync(
    p,
    JSON.stringify({
      mcpServers: {
        filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
        github: { command: "docker", args: ["run"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: FAKE_KEY, PATH: "/usr/bin" } },
        remote: { type: "http", url: "https://mcp.example.com/mcp", headers: { "X-Api-Key": FAKE_KEY } },
        insecure: { type: "http", url: "http://example.com/mcp" },
        broken: 42,
      },
      otherSetting: true,
    }),
  );
  return p;
}

test("import preview lists mappable servers and secret key NAMES, never values", async () => {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: writeClaudeConfig() });
  await store.add({ name: "filesystem", transport: { type: "stdio", command: "x" } });
  const r = store.previewClaudeDesktop();
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
  expect(r.candidates.map((c) => c.name)).toEqual(["filesystem", "github", "remote"]);
  expect(r.candidates[0]).toMatchObject({ exists: true, id: "filesystem" });
  expect(r.candidates[1]).toMatchObject({ exists: false, id: "github", secret_keys: ["GITHUB_PERSONAL_ACCESS_TOKEN"], transport: { type: "stdio", command: "docker", args: ["run"] } });
  expect(r.candidates[2]).toMatchObject({ transport: { type: "http", url: "https://mcp.example.com/mcp" }, secret_keys: ["X-Api-Key"] });
});

test("import confirm: imported connectors start disabled, existing names are skipped, names filter applies", async () => {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets, claudeDesktopConfigPath: writeClaudeConfig() });
  await store.add({ name: "filesystem", transport: { type: "stdio", command: "x" } });
  const r = await store.importClaudeDesktop(["filesystem", "github"]);
  expect(r).toEqual({ ok: true, imported: ["github"], skipped: ["filesystem"] });
  expect(store.get("github")).toMatchObject({ enabled: false, source: "claude-desktop" });
  expect(secrets.get("connector.github.env.GITHUB_PERSONAL_ACCESS_TOKEN")).toBe(FAKE_KEY);
  const all = await store.importClaudeDesktop();
  expect(all).toEqual({ ok: true, imported: ["remote"], skipped: ["filesystem", "github"] });
});

test("import with no Claude Desktop config reports not_found", async () => {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dir, "missing.json") });
  expect(store.previewClaudeDesktop()).toEqual({ ok: false, error: "not_found" });
  expect(await store.importClaudeDesktop()).toEqual({ ok: false, error: "not_found" });
});

test("Keychain secrets: value is base64 on the stdin writer, decoded on read, foreign accounts refused", async () => {
  const kc = new Map<string, string>();
  const writes: Array<{ account: string; value: string }> = [];
  const s = createKeychainConnectorSecrets({
    service: "agentic-engine-test",
    keychainGet: (_svc, a) => (kc.has(a) ? { ok: true, value: kc.get(a)! } : { ok: false, reason: "missing" }),
    keychainSet: async (_svc, a, v) => {
      writes.push({ account: a, value: v });
      kc.set(a, v);
      return { ok: true };
    },
    keychainDelete: async (_svc, a) => {
      kc.delete(a);
    },
  });
  const value = 'Bearer with spaces "and quotes" ünïcode';
  expect(await s.set("connector.x.header.Authorization", value)).toBe(true);
  expect(writes[0]!.value).toMatch(/^[A-Za-z0-9+/=]+$/);
  expect(s.get("connector.x.header.Authorization")).toBe(value);
  expect(await s.set("ANTHROPIC_API_KEY", "x")).toBe(false);
  expect(s.get("ANTHROPIC_API_KEY")).toBeUndefined();
  await s.delete("connector.x.header.Authorization");
  expect(s.get("connector.x.header.Authorization")).toBeUndefined();
});

test("Keychain secrets: a write that reports success but did not store the value is a failed write", async () => {
  const account = "connector.x.env.API_KEY";
  const old = Buffer.from("sk-ant-test-old").toString("base64");
  for (const kept of [undefined, old]) {
    const s = createKeychainConnectorSecrets({
      service: "agentic-engine-test",
      keychainGet: () => (kept === undefined ? { ok: false, reason: "missing" } : { ok: true, value: kept }),
      keychainSet: async () => ({ ok: true }),
      keychainDelete: async () => {},
    });
    expect(await s.set(account, "sk-ant-test-new")).toBe(false);
    expect(s.get(account)).toBe(kept === undefined ? undefined : "sk-ant-test-old");
  }
});

test("Keychain secrets: a refused read is not remembered; the key is found once the Keychain answers", () => {
  const account = "connector.x.env.API_KEY";
  for (const reason of ["acl_denied", "cli_not_found"] as const) {
    let locked = true;
    const s = createKeychainConnectorSecrets({
      service: "agentic-engine-test",
      keychainGet: () => (locked ? { ok: false, reason } : { ok: true, value: Buffer.from("sk-ant-test-x").toString("base64") }),
      keychainSet: async () => ({ ok: true }),
      keychainDelete: async () => {},
    });
    expect(s.get(account)).toBeUndefined();
    locked = false;
    expect(s.get(account)).toBe("sk-ant-test-x");
  }
});

test("(B) Keychain secrets: a missing account is looked up once (cached miss), cleared by set and delete", async () => {
  const kc = new Map<string, string>();
  let lookups = 0;
  const s = createKeychainConnectorSecrets({
    service: "agentic-engine-test",
    keychainGet: (_svc, a) => {
      lookups++;
      return kc.has(a) ? { ok: true, value: kc.get(a)! } : { ok: false, reason: "missing" };
    },
    keychainSet: async (_svc, a, v) => {
      kc.set(a, v);
      return { ok: true };
    },
    keychainDelete: async (_svc, a) => {
      kc.delete(a);
    },
  });
  const account = "connector.x.env.API_KEY";
  expect(s.get(account)).toBeUndefined();
  expect(s.get(account)).toBeUndefined();
  expect(lookups).toBe(1);
  expect(await s.set(account, "sk-ant-test-x")).toBe(true);
  expect(s.get(account)).toBe("sk-ant-test-x");
  await s.delete(account);
  const before = lookups;
  expect(s.get(account)).toBeUndefined();
  expect(s.get(account)).toBeUndefined();
  expect(lookups).toBe(before + 1);
});

test("deriveConnectorId: slug, 24-char cap, uniqueness suffix, fallback", () => {
  expect(deriveConnectorId("Linear", new Set())).toBe("linear");
  expect(deriveConnectorId("Linear", new Set(["linear"]))).toBe("linear-2");
  expect(deriveConnectorId("A very long connector name indeed", new Set())).toBe("a-very-long-connector-na");
  expect(deriveConnectorId("A very long connector name indeed", new Set(["a-very-long-connector-na"]))).toBe("a-very-long-connector-2");
  expect(deriveConnectorId("!!!", new Set())).toBe("connector");
});

test("qualifyToolName: sanitized, ≤ 64 chars, collisions suffixed", () => {
  const taken = new Set<string>();
  expect(qualifyToolName("gh", "search.issues", taken)).toBe("gh__search_issues");
  expect(qualifyToolName("gh", "search/issues", taken)).toBe("gh__search_issues_2");
  const long = qualifyToolName("gh", "x".repeat(100), taken);
  expect(long.length).toBe(64);
  const long2 = qualifyToolName("gh", "x".repeat(101), taken);
  expect(long2.length).toBe(64);
  expect(long2).not.toBe(long);
  expect(long2).toMatch(/^[A-Za-z0-9_-]+$/);
});

test("concurrent adds of the same name never share an id (the id is reserved before the Keychain await)", async () => {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  const body = { name: "Same", transport: { type: "stdio" as const, command: "x", args: [], env: { TOKEN: FAKE_KEY } } };
  const results = await Promise.all([store.add(body), store.add(body), store.add(body)]);
  const ids = results.map((r) => (r.ok ? r.record.id : "failed"));
  expect(ids).toEqual(["same", "same-2", "same-3"]);
  expect(store.list().map((c) => c.id)).toEqual(["same", "same-2", "same-3"]);
  for (const id of ids) expect(secrets.get(`connector.${id}.env.TOKEN`)).toBe(FAKE_KEY);
  expect(new ConnectorStore({ dataDir: dir, secrets }).list()).toHaveLength(3);
});

test("the Engine's own connector id is reserved: never derived, and a hand-edited record with it is ignored", async () => {
  expect(deriveConnectorId("Engine", new Set())).toBe("engine-2");
  expect(deriveConnectorId("engine!", new Set(["engine-2"]))).toBe("engine-3");
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  const r = await store.add({ name: "Engine", transport: { type: "http", url: "https://mcp.example.com/mcp" } });
  expect(r.ok && r.record.id).toBe("engine-2");

  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const rec = (id: string) => ({ id, name: id, enabled: true, source: "manual", transport: { type: "http", url: "https://mcp.example.com/mcp", headers: {} }, tools: {} });
    writeFileSync(join(dir, CONNECTORS_FILENAME), JSON.stringify({ version: 1, connectors: [rec("engine"), rec("linear")] }));
    const loaded = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
    expect(loaded.list().map((c) => c.id)).toEqual(["linear"]);
    expect(loaded.get("engine")).toBeUndefined();
  } finally {
    err.mockRestore();
  }
});

test("update: a tool key is an own property (even __proto__) and the others stay", async () => {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  const r = await store.add({ name: "Fixture", transport: { type: "stdio", command: "node" } });
  if (!r.ok) throw new Error("add failed");
  store.update(r.record.id, { tools: { other: "off" } });
  store.update(r.record.id, { tools: { ["__proto__"]: "auto" } });
  store.update(r.record.id, { tools: { delete_file: "auto" } });
  expect(Object.hasOwn(store.get(r.record.id)!.tools, "__proto__")).toBe(true);
  const again = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() }).get(r.record.id)!;
  expect(Object.hasOwn(again.tools, "__proto__")).toBe(false);
  expect(again.tools["delete_file"]).toBe("auto");
  expect(again.tools["other"]).toBe("off");
});

test("update: a failed file write leaves memory as it was and throws", async () => {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  const r = await store.add({ name: "Fixture", transport: { type: "stdio", command: "node" } });
  if (!r.ok) throw new Error("add failed");
  rmSync(dir, { recursive: true, force: true });
  expect(() => store.update(r.record.id, { enabled: false, tools: { delete_file: "auto" } })).toThrow();
  const rec = store.get(r.record.id)!;
  expect(Object.hasOwn(rec.tools, "delete_file")).toBe(false);
  expect(rec.enabled).toBe(r.record.enabled);
});

test("a Claude Desktop config that cannot be read is unreadable, one without servers is empty", async () => {
  const path = join(dir, "claude_desktop_config.json");
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: path });
  for (const text of ["", '{"mcpServers": {', "[]", '{"mcpServers": 7}']) {
    writeFileSync(path, text);
    expect([text, store.previewClaudeDesktop()]).toEqual([text, { ok: false, error: "unreadable" }]);
    expect([text, await store.importClaudeDesktop()]).toEqual([text, { ok: false, error: "unreadable" }]);
  }
  for (const text of ["{}", '{"mcpServers": {}}', '{"globalShortcut": "x"}']) {
    writeFileSync(path, text);
    expect([text, store.previewClaudeDesktop()]).toEqual([text, { ok: true, candidates: [] }]);
  }
});
