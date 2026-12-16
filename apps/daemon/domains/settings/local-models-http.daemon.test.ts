/**
 * GET /settings/local-models through the real daemon: the real SettingsStore points the
 * "ollama" endpoint at a real loopback stand-in for Ollama, so the whole path runs.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "../memory/token-store.js";
import { defaultSettings } from "./schema.js";
import { SettingsStore } from "./store.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let ollama: ReturnType<typeof Bun.serve>;
let token: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "local-models-http-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  ollama = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: [{ id: "qwen3:8b" }] }) });
  const settings = new SettingsStore(dataDir);
  const s = defaultSettings();
  s.endpoints = { ollama: { baseUrl: `http://127.0.0.1:${ollama.port}/v1`, profile: "ollama" } };
  expect(settings.save(s).ok).toBe(true);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { settings, keyStatus: () => "missing" });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  await ollama.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

const url = (q: string) => `http://127.0.0.1:${server.port}/settings/local-models${q}`;

test("needs the token; refuses a foreign Origin", async () => {
  expect((await fetch(url("?endpoint=ollama"))).status).toBe(401);
  const res = await fetch(url("?endpoint=ollama"), { headers: { authorization: `Bearer ${token}`, origin: "http://evil.example" } });
  expect(res.status).toBe(403);
});

test("lists the models the local server has", async () => {
  const res = await fetch(url("?endpoint=ollama"), { headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost" } });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ reachable: true, models: ["qwen3:8b"] });
});

test("a URL instead of an endpoint name is not followed", async () => {
  const res = await fetch(url(`?endpoint=${encodeURIComponent("http://169.254.169.254/latest")}`), { headers: { authorization: `Bearer ${token}` } });
  expect(await res.json()).toEqual({ reachable: false, reason: "unknown_endpoint" });
});
