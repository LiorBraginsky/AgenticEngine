/**
 * ConnectorManager against a REAL stdio MCP server (fixtures/stdio-fixture-server.ts) through
 * the real @modelcontextprotocol/client. Every child is killed in afterEach.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorManager, appUriFromMeta, effectivePolicy, parseTools } from "./manager.js";
import { ConnectorStore } from "./store.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { FIXTURE_APP_URI, FIXTURE_SERVER_PATH as FIXTURE_PATH } from "./fixtures/stdio-fixture-server.js";

let dir: string;
let manager: ConnectorManager | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connectors-mgr-"));
});
afterEach(async () => {
  await manager?.closeAll();
  manager = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition not met before deadline");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function setup(env: Record<string, string> = {}): Promise<{ store: ConnectorStore; m: ConnectorManager }> {
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add({ name: "Fixture", transport: { type: "stdio", command: process.execPath, args: [FIXTURE_PATH], env } });
  // A cold stdio spawn can exceed the production per-turn deadline on a loaded CI box: these tests
  // are about connecting, not the deadline (which has its own test below).
  manager = new ConnectorManager({ store, port: () => 7777, toolsDeadlineMs: 10_000 });
  return { store, m: manager };
}

test("connects lazily over stdio, lists tools with default policies, calls a tool, reads the app resource", async () => {
  const { m } = await setup({ FIXTURE_TOKEN: "sk-ant-test-fixture" });
  expect(m.status("fixture")).toEqual({ status: "idle" });
  const sets = await m.listTools();
  expect(m.status("fixture")).toEqual({ status: "ready" });
  expect(sets).toHaveLength(1);
  const byName = Object.fromEntries(sets[0]!.tools.map((t) => [t.name, t]));
  expect(byName["get_weather"]).toMatchObject({ readOnly: true, policy: "auto", title: "Get weather" });
  expect(byName["delete_file"]).toMatchObject({ readOnly: false, policy: "ask" });
  expect(byName["show_dashboard"]).toMatchObject({ appUri: FIXTURE_APP_URI, policy: "auto" });
  const r = await m.callTool("fixture", "get_weather", { city: "Paris" });
  expect(r).toMatchObject({ content: [{ type: "text", text: "Sunny in Paris, 21C" }] });
  const res = await m.readResource("fixture", FIXTURE_APP_URI);
  expect(res).toMatchObject({ contents: [{ mimeType: "text/html;profile=mcp-app" }] });
});

test("disconnect and closeAll kill the stdio child", async () => {
  const { m } = await setup();
  expect(await m.ensureConnected("fixture")).toBe(true);
  const pid = m.childPid("fixture")!;
  expect(isAlive(pid)).toBe(true);
  await m.disconnect("fixture");
  await waitFor(() => !isAlive(pid));
  expect(m.status("fixture")).toEqual({ status: "idle" });
  expect(await m.ensureConnected("fixture")).toBe(true);
  const pid2 = m.childPid("fixture")!;
  await m.closeAll();
  await waitFor(() => !isAlive(pid2));
  expect(await m.ensureConnected("fixture")).toBe(false); // closed for good
});

test("user policy overrides win; disabled connectors are not listed", async () => {
  const { store, m } = await setup();
  store.update("fixture", { tools: { get_weather: "off", delete_file: "auto" } });
  const sets = await m.listTools();
  const byName = Object.fromEntries(sets[0]!.tools.map((t) => [t.name, t.policy]));
  expect(byName).toMatchObject({ get_weather: "off", delete_file: "auto" });
  store.update("fixture", { enabled: false });
  expect(m.hasEnabledConnectors()).toBe(false);
  expect(await m.listTools()).toEqual([]);
  expect(m.status("fixture")).toEqual({ status: "disabled" });
});

test("a connector that cannot start is marked error and skipped; it never throws", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
    await store.add({ name: "broken", transport: { type: "stdio", command: "/nonexistent/definitely-not-here", args: [] } });
    manager = new ConnectorManager({ store, port: () => 7777, connectTimeoutMs: 3000 });
    expect(await manager.listTools()).toEqual([]);
    expect(manager.status("broken").status).toBe("error");
    await expect(manager.callTool("broken", "x", {})).rejects.toThrow();
  } finally {
    err.mockRestore();
  }
});

test("a missing Keychain secret marks the connector error by NAME, without spawning", async () => {
  const { store, m } = await setup({ API_KEY: "sk-ant-test-x" });
  await store.secretStore.delete("connector.fixture.env.API_KEY");
  expect(await m.ensureConnected("fixture")).toBe(false);
  expect(m.status("fixture")).toEqual({ status: "error", error: "missing secret API_KEY" });
  expect(m.childPid("fixture")).toBeNull();
});

test("parseTools: drops malformed tools, defaults the schema, reads legacy ui/resourceUri and app-only visibility", () => {
  const tools = parseTools([
    { name: "ok", inputSchema: { type: "object", properties: {} } },
    { nope: true },
    { name: "legacy", _meta: { "ui/resourceUri": "ui://x/y" } },
    { name: "apponly", _meta: { ui: { resourceUri: "ui://x/z", visibility: ["app"] } } },
    { name: "ok" },
  ]);
  expect(tools.map((t) => t.name)).toEqual(["ok", "legacy", "apponly"]);
  expect(tools[1]).toMatchObject({ appUri: "ui://x/y", modelVisible: true, inputSchema: { type: "object", properties: {} } });
  expect(tools[2]).toMatchObject({ modelVisible: false });
  expect(appUriFromMeta({ ui: { resourceUri: "https://not-ui" } })).toBeUndefined();
});

/** A stdio "server" that starts but never answers initialize (a hung connector). */
const HANG_ARGS = ["-e", "setInterval(() => {}, 1000)"];

test("(B) a connection that closes is backed off like a failed connect: the dead server is not respawned next turn", async () => {
  const { m } = await setup();
  expect(await m.ensureConnected("fixture")).toBe(true);
  const pid = m.childPid("fixture")!;
  process.kill(pid, "SIGKILL");
  await waitFor(() => m.status("fixture").status === "error");
  expect(m.status("fixture")).toEqual({ status: "error", error: "connection closed" });
  expect(await m.ensureConnected("fixture")).toBe(false);
  expect(m.childPid("fixture")).toBeNull();
});

test("(B) listTools waits at most the tools deadline: a hung connector is skipped and keeps connecting", async () => {
  const { store, m: warm } = await setup();
  await warm.closeAll();
  await store.add({ name: "Hang", transport: { type: "stdio", command: process.execPath, args: HANG_ARGS } });
  manager = new ConnectorManager({ store, port: () => 7777, toolsDeadlineMs: 200, connectTimeoutMs: 60_000 });
  expect(await manager.ensureConnected("fixture")).toBe(true);
  const t0 = Date.now();
  const sets = await manager.listTools();
  expect(Date.now() - t0).toBeLessThan(3000);
  expect(sets.map((s) => s.connectorId)).toEqual(["fixture"]);
  expect(manager.status("hang")).toEqual({ status: "connecting" });
});

test("(B) closeAll kills an in-flight connect's child at once instead of waiting for the connect timeout", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
    await store.add({ name: "Hang", transport: { type: "stdio", command: process.execPath, args: HANG_ARGS } });
    manager = new ConnectorManager({ store, port: () => 7777, connectTimeoutMs: 60_000 });
    const connecting = manager.ensureConnected("hang");
    await waitFor(() => manager!.childPid("hang") !== null);
    const pid = manager.childPid("hang")!;
    const t0 = Date.now();
    await manager.closeAll();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(await connecting).toBe(false);
    await waitFor(() => !isAlive(pid));
  } finally {
    err.mockRestore();
  }
});

test("a connect whose record is removed (or disabled) meanwhile is superseded: it closes what it opened", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const change of ["remove", "disable"] as const) {
      const { store, m } = await setup();
      const connecting = m.ensureConnected("fixture");
      const pid = m.childPid("fixture");
      // DELETE removes the record BEFORE it disconnects; no disconnect() here on purpose.
      if (change === "remove") await store.remove("fixture");
      else store.update("fixture", { enabled: false });
      expect([change, await connecting]).toEqual([change, false]);
      expect(m.childPid("fixture")).toBeNull();
      if (pid !== null) await waitFor(() => !isAlive(pid));
      await m.closeAll();
      rmSync(dir, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), "connectors-mgr-"));
    }
  } finally {
    err.mockRestore();
  }
});

test("callTool with a timeout bounds the connect too: a hung connector fails fast instead of after the connect timeout", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
    await store.add({ name: "Hang", transport: { type: "stdio", command: process.execPath, args: HANG_ARGS } });
    manager = new ConnectorManager({ store, port: () => 7777, connectTimeoutMs: 60_000 });
    const t0 = Date.now();
    await expect(manager.callTool("hang", "x", {}, { timeoutMs: 200 })).rejects.toThrow("timed out");
    await expect(manager.readResource("hang", "ui://x", { timeoutMs: 0 })).rejects.toThrow("timed out");
    expect(Date.now() - t0).toBeLessThan(3000);
  } finally {
    err.mockRestore();
  }
});

test("effectivePolicy: Object.prototype member names behave like any other tool name", () => {
  const rec = { id: "x", name: "x", enabled: true, source: "manual", transport: { type: "stdio", command: "c", args: [], env: {} }, tools: { toString: "off" } } as const;
  const t = (name: string, readOnly: boolean) => ({ name, inputSchema: {}, readOnly, modelVisible: true });
  const record = structuredClone(rec) as unknown as Parameters<typeof effectivePolicy>[0];
  expect(effectivePolicy(record, t("constructor", false))).toBe("ask");
  expect(effectivePolicy(record, t("__proto__", true))).toBe("auto");
  expect(effectivePolicy(record, t("hasOwnProperty", false))).toBe("ask");
  expect(effectivePolicy(record, t("toString", true))).toBe("off");
});
