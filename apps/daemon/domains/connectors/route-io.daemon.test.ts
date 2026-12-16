/**
 * Producer → consumer for the connectors routes: the REAL daemon, ConnectorStore and
 * ConnectorManager with a REAL stdio MCP server (fixtures/stdio-fixture-server.ts) answer the
 * connectors routes the overlay calls, and each success reply passes the client's check declared
 * in @agentic/contracts ROUTE_IO. Secrets are in memory; catalog entries are added but not
 * connected (no network); links are recorded, not opened.
 *
 * Not here: `connectors.oauth-start` (a success needs a full OAuth authorization server; the
 * existing oauth.e2e.daemon.test.ts drives it, without the ROUTE_IO check).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type ConnectorView, type HttpRouteId } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { FIXTURE_SERVER_PATH } from "./fixtures/stdio-fixture-server.js";
import { ConnectorManager } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";

/** Connects only the fixture: a catalog entry added here must not reach the network. */
class FixtureOnlyManager extends ConnectorManager {
  override kick(id: string): void {
    if (id === "fixture") super.kick(id);
  }
}

let dataDir: string;
let server: { port?: number; stop(close?: boolean): Promise<void> };
let token: string;
const opened: string[] = [];
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "connectors-route-io-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  const claudeDesktopConfigPath = join(dataDir, "claude_desktop_config.json");
  writeFileSync(claudeDesktopConfigPath, JSON.stringify({ mcpServers: { imported: { command: process.execPath, args: [FIXTURE_SERVER_PATH] } } }));
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath });
  let port = 0;
  // Generous tools deadline: a cold stdio spawn on a loaded CI box must not drop the fixture's tools.
  const manager = new FixtureOnlyManager({ store, port: () => port, toolsDeadlineMs: 10_000 });
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { connectors: { store, manager }, openLink: (u) => opened.push(u) });
  port = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(id: HttpRouteId, method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const check = checkReply(id, res.status, res.status === 204 ? undefined : await res.json());
  expect(check).toMatchObject({ ok: true });
  return check.ok ? check.data : undefined;
}

async function until<T>(fn: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("condition not met before deadline");
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("every connectors route the overlay calls (but oauth-start) answers what ROUTE_IO declares", async () => {
  await call("connectors.add", "POST", "/connectors", { name: "Fixture", transport: { type: "stdio", command: process.execPath, args: [FIXTURE_SERVER_PATH] } });
  // The list while connecting, then once the fixture's tools are in.
  await call("connectors.list", "GET", "/connectors");
  await until(async () => {
    const { connectors } = (await call("connectors.list", "GET", "/connectors")) as { connectors: ConnectorView[] };
    return connectors[0]?.status === "ready" ? true : undefined;
  });
  const updated = (await call("connectors.update", "PATCH", "/connectors/fixture", { tools: { delete_file: "off" } })) as { connector: ConnectorView };
  expect(updated.connector.tools.find((t) => t.name === "delete_file")?.policy).toBe("off");
  await call("connectors.check", "POST", "/connectors/fixture/check");
  const result = (await call("connectors.apps-call", "POST", "/connectors/apps/call", { connector_id: "fixture", tool_name: "get_weather", arguments: { city: "Rome" } })) as { result: unknown };
  expect(result.result).toEqual({ content: [{ type: "text", text: "Sunny in Rome, 21C" }] });

  const preview = (await call("connectors.import", "POST", "/connectors/import/claude-desktop", { confirm: false })) as { candidates: unknown[] };
  expect(preview.candidates).toHaveLength(1);
  expect(await call("connectors.import", "POST", "/connectors/import/claude-desktop", { confirm: true, names: ["imported"] })).toEqual({ imported: ["imported"], skipped: [] });

  await call("connectors.catalog", "GET", "/connectors/catalog");
  await call("connectors.catalog-add", "POST", "/connectors/catalog/notion/add", {});
  await call("connectors.open-link", "POST", "/connectors/open-link", { url: "https://example.com/a" });
  expect(opened).toEqual(["https://example.com/a"]);
  await call("connectors.remove", "DELETE", "/connectors/fixture");
});
