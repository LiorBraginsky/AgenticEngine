/**
 * ConnectorManager against a REAL stdio MCP server (fixtures/stdio-fixture-server.ts) through
 * the real @modelcontextprotocol/client. Every child is killed in afterEach.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CREDENTIAL_HEADER_RE, ConnectorManager, appUriFromMeta, classifyConnectError, effectivePolicy, oauthStartFailure, parseTools, shortReason, stderrLines } from "./manager.js";
import { ConnectorStore } from "./store.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { MAX_LINE_CHARS, readAhead, registerSecret } from "../../src/log-guard.js";
import { FIXTURE_APP_URI, FIXTURE_SERVER_PATH as FIXTURE_PATH } from "./fixtures/stdio-fixture-server.js";

/** Key-block markers are built at run time, so no key-shaped literal sits in the repository. */
function pemLine(edge: "BEGIN" | "END", kind = ""): string {
  const dashes = "-".repeat(5);
  return dashes + [edge, kind + "PRIVATE", "KEY"].join(" ") + dashes;
}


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

test("connecting and the call share one timeout: time spent connecting is not given back to the call", async () => {
  const { store, m: unused } = await setup();
  await unused.closeAll();
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const lateOnceConnected = () => {
      const m: ConnectorManager = new ConnectorManager({ store, port: () => 7777, now: () => (m.childPid("fixture") !== null && m.status("fixture").status === "ready" ? 10_000 : 0) });
      manager = m;
      return m;
    };
    const direct = lateOnceConnected();
    await expect(direct.callTool("fixture", "get_weather", { city: "Oslo" }, { timeoutMs: 10_000 })).rejects.toThrow("no time left");
    await direct.closeAll();
    const checked = await lateOnceConnected().callChecked("fixture", "get_weather", { city: "Oslo" }, { allowAsk: false, deadlineMs: 10_000 });
    expect(checked).toMatchObject({ ok: false, error: "call_failed", message: expect.stringContaining("connect timed out after 0s") });
  } finally {
    err.mockRestore();
  }
});

test("a connector's child gets its own env and a few basics, nothing else of the daemon's env", async () => {
  const out = join(dir, "child-env.json");
  const script = `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(`${out}.tmp`)}, JSON.stringify(process.env)); fs.renameSync(${JSON.stringify(`${out}.tmp`)}, ${JSON.stringify(out)}); process.stdin.on("end", () => process.exit(0)).resume();`;
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add({ name: "Env", transport: { type: "stdio", command: process.execPath, args: ["-e", script], env: { LOG_LEVEL: "debug" } } });
  const err = spyOn(console, "error").mockImplementation(() => {});
  const planted = ["DAEMON_ONLY_VALUE", "ANTHROPIC_API_KEY"];
  const before = planted.map((name) => process.env[name]);
  for (const name of planted) process.env[name] = "stays-in-the-daemon";
  try {
    manager = new ConnectorManager({ store, port: () => 7777 });
    const connecting = manager.ensureConnected("env");
    await waitFor(() => existsSync(out));
    const env = JSON.parse(readFileSync(out, "utf8")) as Record<string, string>;
    expect(env["LOG_LEVEL"]).toBe("debug");
    expect(env["PATH"]).toBe(process.env["PATH"]!);
    const allowed = new Set(["PATH", "HOME", "TMPDIR", "LANG", "LOGNAME", "SHELL", "TERM", "USER", "LOG_LEVEL", "BUN_OPTIONS"]);
    expect(Object.keys(env).filter((name) => !allowed.has(name))).toEqual([]);
    await manager.closeAll();
    await connecting;
  } finally {
    planted.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
    err.mockRestore();
  }
});

const deleteRequest = (connectorInstance: string | undefined) => ({
  threadId: "t1",
  connectorId: "fixture",
  connectorName: "Fixture",
  connectorInstance,
  toolName: "delete_file",
  arguments: { path: "/tmp/never-real" },
});

test("allowAlways saves auto for the approved tool only: another ask tool of the connector still asks", async () => {
  const { store, m } = await setup({ FIXTURE_PROTO_TOOLS: "1" });
  const policies = async () => new Map((await m.listTools())[0]!.tools.map((t) => [t.name, t.policy] as const));
  const before = await policies();
  expect([before.get("delete_file"), before.get("constructor")]).toEqual(["ask", "ask"]);
  expect(m.allowAlways(m.approvals.pending.create(deleteRequest(store.instanceOf("fixture"))))).toBe(true);
  const after = await policies();
  expect([after.get("delete_file"), after.get("constructor")]).toEqual(["auto", "ask"]);
});

test("an approval bound to no connector instance is expired: nothing runs", async () => {
  const { store, m } = await setup();
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const run = (instance: string | undefined) => m.approvals.run(m.approvals.pending.create(deleteRequest(instance)), 10_000);
    expect(await run(undefined)).toMatchObject({ ok: false, error: "expired" });
    expect(m.status("fixture")).toEqual({ status: "idle" });
    expect((await run(store.instanceOf("fixture"))).ok).toBe(true);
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

// ── Health (Settings → Connectors) ─────────────────────────────────────────

test("health: a command that is not installed is error_kind not_installed, with checked_at; ready clears the kind", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
    await store.add({ name: "broken", transport: { type: "stdio", command: "/nonexistent/definitely-not-here", args: [] } });
    manager = new ConnectorManager({ store, port: () => 7777, connectTimeoutMs: 3000 });
    const before = Date.now();
    expect(await manager.ensureConnected("broken")).toBe(false);
    const h = manager.health("broken");
    expect(h).toMatchObject({ status: "error", error_kind: "not_installed" });
    expect(h.checked_at).toBeGreaterThanOrEqual(before);
  } finally {
    err.mockRestore();
  }
  const { store: fixtureStore, m } = await setup();
  expect(await m.ensureConnected("fixture")).toBe(true);
  const ok = m.health("fixture");
  expect(ok.status).toBe("ready");
  expect(ok.error_kind).toBeUndefined();
  expect(typeof ok.checked_at).toBe("number");
  expect(m.view(fixtureStore.get("fixture")!)).toMatchObject({ status: "ready", checked_at: ok.checked_at });
});

test("health: a missing Keychain secret is error_kind missing_secret; idle and disabled carry no kind or time", async () => {
  const { store, m } = await setup({ API_KEY: "sk-ant-test-x" });
  expect(m.health("fixture")).toEqual({ status: "idle" });
  await store.secretStore.delete("connector.fixture.env.API_KEY");
  expect(await m.ensureConnected("fixture")).toBe(false);
  expect(m.health("fixture")).toMatchObject({ status: "error", error: "missing secret API_KEY", error_kind: "missing_secret" });
  store.update("fixture", { enabled: false });
  expect(m.health("fixture")).toEqual({ status: "disabled" });
});

test("check(): retries at once, ignoring the failure backoff that ensureConnected honours", async () => {
  let now = 1_000_000;
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  await store.add({ name: "Fixture", transport: { type: "stdio", command: process.execPath, args: [FIXTURE_PATH], env: { API_KEY: "sk-ant-test-x" } } });
  manager = new ConnectorManager({ store, port: () => 7777, toolsDeadlineMs: 10_000, now: () => now });
  const secret = store.secretStore.get("connector.fixture.env.API_KEY")!;
  await store.secretStore.delete("connector.fixture.env.API_KEY");
  expect(await manager.ensureConnected("fixture")).toBe(false);
  await store.secretStore.set("connector.fixture.env.API_KEY", secret); // the user fixed it
  now += 1000; // still inside the backoff
  expect(await manager.ensureConnected("fixture")).toBe(false); // backoff: not retried
  expect(await manager.check("fixture")).toBe(true); // Check again: retried now
  expect(manager.health("fixture").status).toBe("ready");
  expect(await manager.check("nope")).toBe(false);
});

test("classifyConnectError: kinds from codes and messages", () => {
  const coded = (code: string, msg = "x") => Object.assign(new Error(msg), { code });
  expect(classifyConnectError(new Error("missing secret API_KEY"))).toBe("missing_secret");
  expect(classifyConnectError(coded("ENOENT", "spawn npx ENOENT"))).toBe("not_installed");
  expect(classifyConnectError(new Error('Executable not found in $PATH: "uvx"'))).toBe("not_installed");
  expect(classifyConnectError(new Error("connect timed out after 15s"))).toBe("timeout");
  expect(classifyConnectError(coded("ConnectionRefused", "Unable to connect. Is the computer able to access the url?"))).toBe("network");
  expect(classifyConnectError(new TypeError("fetch failed"))).toBe("network");
  expect(classifyConnectError(new Error("connection closed"))).toBe("closed");
  expect(classifyConnectError(new Error("MCP error -32603: boom"))).toBe("server");
  expect(classifyConnectError("weird")).toBe("server");
});

test("oauthStartFailure: no dynamic registration ⇒ unsupported with a token hint; other failures keep a plain message", () => {
  const u = oauthStartFailure(new Error("Incompatible auth server: does not support dynamic client registration"));
  expect(u).toMatchObject({ ok: false, error: "unsupported" });
  expect(u.message).toContain("access token");
  expect(oauthStartFailure(new TypeError("fetch failed"))).toMatchObject({ error: "failed", message: expect.stringContaining("Could not reach") });
  expect(oauthStartFailure(new Error("boom"))).toMatchObject({ error: "failed" });
});

test("check() on a ready connector re-lists its tools and keeps the same server process (calls in flight live on)", async () => {
  const { m } = await setup();
  expect(await m.ensureConnected("fixture")).toBe(true);
  const pid = m.childPid("fixture");
  expect(pid).not.toBeNull();
  expect(await m.check("fixture")).toBe(true);
  expect(m.childPid("fixture")).toBe(pid);
  expect(isAlive(pid!)).toBe(true);
});

test("check() on a connector whose server died while it still looked ready reconnects with a new process", async () => {
  const { m } = await setup();
  expect(await m.ensureConnected("fixture")).toBe(true);
  const pid = m.childPid("fixture")!;
  process.kill(pid, "SIGKILL");
  expect(await m.check("fixture")).toBe(true);
  expect(m.health("fixture").status).toBe("ready");
  const fresh = m.childPid("fixture");
  expect(fresh).not.toBeNull();
  expect(fresh).not.toBe(pid);
});

test("CREDENTIAL_HEADER_RE: credential headers match, ordinary ones do not", () => {
  for (const h of ["Authorization", "authorization", "X-API-Key", "Api-Key", "X-Auth-Token", "X-Client-Secret", "Cookie"]) expect([h, CREDENTIAL_HEADER_RE.test(h)]).toEqual([h, true]);
  for (const h of ["Accept", "X-Workspace-Id", "User-Agent", "X-Region"]) expect([h, CREDENTIAL_HEADER_RE.test(h)]).toEqual([h, false]);
});

// ── Secrets stay out of the log (log-guard.ts) ──────────────────────────────

test("debug stderr from a connector is logged with its own secret and token shapes redacted", async () => {
  const secret = "fixture-secret-value-123456";
  const prevDebug = process.env["AGENTIC_CONNECTOR_DEBUG"];
  process.env["AGENTIC_CONNECTOR_DEBUG"] = "1";
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  try {
    const { m } = await setup({ FIXTURE_TOKEN: secret });
    // The fixture echoes the city to its stderr: a server printing the token it was given.
    await m.callTool("fixture", "get_weather", { city: `leak ${secret} Authorization: Bearer abcdefgh12345678` });
    await waitFor(() => lines.some((l) => l.includes("WEATHER_RAN")));
    const line = lines.find((l) => l.includes("WEATHER_RAN"))!;
    expect(line).toStartWith("[connector:fixture:stderr] WEATHER_RAN leak [redacted]");
    expect(line).toContain("Bearer [redacted]");
    expect(lines.join("\n")).not.toContain(secret);
    expect(lines.join("\n")).not.toContain("abcdefgh12345678");
  } finally {
    spy.mockRestore();
    if (prevDebug === undefined) delete process.env["AGENTIC_CONNECTOR_DEBUG"];
    else process.env["AGENTIC_CONNECTOR_DEBUG"] = prevDebug;
  }
});

test("debug stderr: a last line without a line break is logged when the server ends", async () => {
  const prevDebug = process.env["AGENTIC_CONNECTOR_DEBUG"];
  process.env["AGENTIC_CONNECTOR_DEBUG"] = "1";
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  try {
    const { m } = await setup();
    await m.callTool("fixture", "get_weather", { city: "last words NOEOL" });
    expect(lines.some((l) => l.includes("WEATHER_RAN"))).toBe(false); // still an unfinished line
    await m.closeAll();
    await waitFor(() => lines.some((l) => l.includes("WEATHER_RAN last words NOEOL")));
  } finally {
    spy.mockRestore();
    if (prevDebug === undefined) delete process.env["AGENTIC_CONNECTOR_DEBUG"];
    else process.env["AGENTIC_CONNECTOR_DEBUG"] = prevDebug;
  }
});

test("without the debug switch a connector's stderr is not logged at all", async () => {
  const prevDebug = process.env["AGENTIC_CONNECTOR_DEBUG"];
  delete process.env["AGENTIC_CONNECTOR_DEBUG"];
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  try {
    const { m } = await setup();
    await m.callTool("fixture", "get_weather", { city: "Paris" });
    await m.closeAll(); // the child's stderr is fully drained once it is gone
    expect(lines.filter((l) => l.includes(":stderr]"))).toEqual([]);
  } finally {
    spy.mockRestore();
    if (prevDebug !== undefined) process.env["AGENTIC_CONNECTOR_DEBUG"] = prevDebug;
  }
});

test("shortReason redacts before it cuts (the text goes to the log, the model and Settings)", () => {
  const key = "sk-ant-test-" + "T".repeat(300);
  const out = shortReason(new Error(`401 Unauthorized for key ${key} at https://u:hunter2pw@mcp.example.test/x`));
  expect(out).toBe("401 Unauthorized for key [redacted] at https://[redacted]@mcp.example.test/x");
});

test("shortReason stays fast on a huge hostile message and sees a value on the next line", () => {
  const started = performance.now();
  shortReason(new Error("invalid password:" + " ".repeat(1_000_000)));
  shortReason(new Error("Set-Cookie:" + "\n".repeat(1_000_000)));
  shortReason(new Error("QUJDREVGR0hJSktMTU5PUA+/".repeat(40_000)));
  expect(performance.now() - started).toBeLessThan(1000);
  expect(shortReason(new Error("token=\n  abcdef0123456789"))).toBe("token= [redacted]");
});

test("shortReason: a registered secret at the edge of what is read does not leak its first part", () => {
  const secret = "edge-of-read-secret-" + "5".repeat(33);
  registerSecret(secret);
  for (let pad = 16_384 - secret.length - 20; pad <= 16_384 - 10; pad++) {
    expect(shortReason(new Error("connect failed" + " ".repeat(pad) + secret))).not.toContain("edge-of-read");
  }
});

test("shortReason: a registered value with line breaks or double spaces is redacted", () => {
  const multi = "first-line-of-secret\nsecond-line-of-secret";
  const spaced = "two  spaces  passphrase";
  registerSecret(multi);
  registerSecret(spaced);
  expect(shortReason(new Error("bad config: " + multi))).toBe("bad config: [redacted]");
  expect(shortReason(new Error("auth failed for " + spaced))).toBe("auth failed for [redacted]");
});

test("shortReason: a registered value with spaces is never half-read at the 16 KB edge", () => {
  const secret = "correct horse battery staple zebra";
  registerSecret(secret);
  const key = "sk-" + "a".repeat(8000);
  for (let pad = 16_384 - key.length - secret.length - 3; pad <= 16_384 - key.length + 3; pad++) {
    expect(shortReason(new Error(key + " " + "y".repeat(pad) + " " + secret + " end"))).not.toContain("correct horse");
  }
});

test("shortReason: a URL's password at the 16 KB edge behind whitespace is not kept", () => {
  const url = "https://deploy:Zq7mK2pX9vB4nL8wT3rY@git.example.test/repo.git";
  for (let at = 0; at <= url.length; at++) {
    expect(shortReason(new Error("\n".repeat(16_384 - at - 1) + " " + url + " more"))).not.toContain("Zq7mK2pX");
  }
});

test("stderrLines: a registered value with spaces split by the endless-line flush is not half-read", () => {
  const secret = "correct-horse battery-staple and-some-more-words";
  registerSecret(secret);
  const pem = pemLine("BEGIN") + "A".repeat(64 * 1024 - 60) + pemLine("END");
  for (let split = 1; split < secret.length; split += 3) {
    const got: string[] = [];
    const l = stderrLines((line) => got.push(line));
    const line = pem.slice(0, 64 * 1024 - split - 30) + pemLine("END") + " " + secret + " tail ".repeat(3000);
    l.push(line.slice(0, 64 * 1024 + 5));
    l.push(line.slice(64 * 1024 + 5) + "\nnext\n");
    expect(got.join("\n")).not.toContain("correct-horse");
    expect(got.join("\n")).not.toContain("battery-staple");
    expect(got.at(-1)).toBe("next");
  }
});

test("shortReason: a message that is only an unreadable blob falls back to a plain reason", () => {
  expect(shortReason(new Error(" ".repeat(20_000)))).toBe("connection failed");
  expect(shortReason(new Error(""))).toBe("connection failed");
});

test("stderrLines joins a secret split across chunks, redacts it, and caps the line", () => {
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push("starting with token=abcdef");
  l.push("0123456789\nsecond ");
  expect(got).toEqual(["starting with token=[redacted]"]);
  l.push("x".repeat(5000));
  l.flush();
  expect(got[1]).toHaveLength(2000);
  l.flush();
  expect(got).toHaveLength(2); // nothing buffered twice
});

test("stderrLines: an endless line is logged cut, with nothing half-read, and its remainder is dropped", () => {
  const key = "sk-ant-test-" + "T".repeat(60);
  const secret = "edge-of-flush-secret-" + "4".repeat(30);
  registerSecret(secret);
  for (const [head, tail] of [
    // a shrinking redaction first, then a secret split by the flush
    ["sk-" + "a".repeat(64 * 1024 - 20) + " " + secret.slice(0, 20), secret.slice(20) + " rest of line\nnext line\n"],
    ["token=" + "b".repeat(64 * 1024 - 10) + " " + key.slice(0, 15), key.slice(15) + " rest\nnext line\n"],
    // the flush falls between a name and its value
    ["x".repeat(64 * 1024 - 8) + " password:", " hunter2-very-secret-value\nnext line\n"],
  ] as const) {
    const got: string[] = [];
    const l = stderrLines((line) => got.push(line));
    l.push(head);
    l.push(tail);
    const all = got.join("\n");
    expect(all).not.toContain("edge-of-flush");
    expect(all).not.toContain("sk-ant-test");
    expect(all).not.toContain("hunter2");
    expect(all).not.toContain("rest");
    expect(got.at(-1)).toBe("next line");
  }
});

test("stderrLines: a line that never ends is logged cut while it still runs, not held until its line break", () => {
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push("z".repeat(MAX_LINE_CHARS + readAhead() + 1));
  expect(got).toHaveLength(1);
  l.push("z".repeat(MAX_LINE_CHARS + readAhead() + 1));
  l.flush();
  expect(got).toHaveLength(1);
});

test("stderrLines: a non-ASCII secret split inside a character is still read whole", () => {
  const secret = "pässwörd-with-ümlauts-ZQXJ9";
  registerSecret(secret);
  const bytes = new TextEncoder().encode(`env dump: ${secret} done\nlast line without a line break`);
  for (let at = 1; at < bytes.length; at++) {
    const got: string[] = [];
    const l = stderrLines((line) => got.push(line));
    l.push(bytes.slice(0, at));
    l.push(bytes.slice(at));
    l.flush();
    expect(got).toEqual(["env dump: [redacted] done", "last line without a line break"]);
  }
});

test("stderrLines: a registered value of several lines is redacted line by line", () => {
  const lines = ["first-line-of-secret-AAA111", "second-line-of-secret-BBB222", "third-line-CCC333"];
  registerSecret(lines.join("\n"));
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push("config:\n  " + lines.join("\r\n  ") + "\nend\n");
  expect(got.map((line) => line.trimEnd())).toEqual(["config:", "  [redacted]", "  [redacted]", "  [redacted]", "end"]);
});

test("stderrLines: the body of a private-key block printed over several lines is not logged", () => {
  const body = ["Zx9".repeat(21), "Yw8".repeat(21), "Vu7".repeat(10)];
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push(["loading key", pemLine("BEGIN"), ...body, pemLine("END"), "key loaded", ""].join("\n"));
  expect(got).toEqual(["loading key", "[redacted]", "[4 lines after a key block marker not logged]", "key loaded"]);
  // a block that never ends stops hiding lines after a bounded number of them
  const endless = stderrLines((line) => got.push(line));
  endless.push(pemLine("BEGIN") + "\n" + "filler line\n".repeat(400) + "visible again\n");
  expect(got.at(-1)).toBe("visible again");
});

test("stderrLines: a key block opened after a closed one, after a stray END, or in a dropped remainder hides its body", () => {
  const body = ["Zx9".repeat(21), "Yw8".repeat(21)];
  const closed = pemLine("BEGIN") + "abc" + pemLine("END");
  for (const first of [closed + " " + pemLine("BEGIN"), pemLine("END") + " then " + pemLine("BEGIN")]) {
    const got: string[] = [];
    const l = stderrLines((line) => got.push(line));
    l.push([first, ...body, pemLine("END"), "after", ""].join("\n"));
    expect(got.join("\n")).not.toContain("Zx9Zx9");
    expect(got.join("\n")).not.toContain("Yw8Yw8");
    expect(got.at(-1)).toBe("after");
  }
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push("x".repeat(MAX_LINE_CHARS + readAhead() + 1)); // flushed cut; the rest of this line is dropped
  l.push(" tail " + pemLine("BEGIN") + "\n" + body.join("\n") + "\n" + pemLine("END") + "\nafter\n");
  expect(got.join("\n")).not.toContain("Zx9Zx9");
  expect(got.at(-1)).toBe("after");
});

test("stderrLines: after an endless line was flushed, the rest of that line is not logged as a line of its own", () => {
  const key = "sk-ant-test-" + "R".repeat(60);
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push("y".repeat(MAX_LINE_CHARS + readAhead() - 20) + " " + key.slice(0, 30)); // past the flush mark
  l.push(key.slice(30) + " still the same line\nnext line\n");
  expect(got).toHaveLength(2);
  expect(got[1]).toBe("next line");
  expect(got.join("\n")).not.toContain("R".repeat(20));
});

test("stderrLines: an END line that opens the next key block keeps hiding", () => {
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push([pemLine("BEGIN"), "Aa1".repeat(21), pemLine("END") + " " + pemLine("BEGIN"), "Bb2".repeat(21), pemLine("END"), "after", ""].join("\n"));
  expect(got.join("\n")).not.toContain("Bb2Bb2");
  expect(got.at(-1)).toBe("after");
});

test("stderrLines: lines hidden when the stream ends are counted in a note, not lost without a trace", () => {
  const got: string[] = [];
  const l = stderrLines((line) => got.push(line));
  l.push("see " + pemLine("BEGIN") + " docs\nuseful1\nuseful2\nuseful3\n");
  l.flush();
  expect(got).toEqual(["see [redacted]", "[3 lines after a key block marker not logged]"]);
  l.push("after\n");
  expect(got.at(-1)).toBe("after");
});

test("shortReason: a value on the line after its name, half-read at the 16 KB edge, shows none of its start", () => {
  for (const value of ["1234567890123456Zq7mKpXvBn", "AbcdefghZq7mKpXvBn12"]) {
    for (let at = 1; at <= 16; at++) {
      const head = "err password:\n";
      const out = shortReason(new Error(" ".repeat(16_384 - head.length - at) + head + value + " tail"));
      expect(out).not.toContain(value.slice(0, 4));
    }
  }
});
