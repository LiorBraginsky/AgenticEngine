/**
 * Producer → consumer for the settings routes: the REAL daemon (startDaemon on an ephemeral port,
 * the real SettingsStore, VoiceModelLibrary over a temp HF cache, a loopback stand-in for Ollama)
 * answers every settings route the overlay calls, and each success reply passes the client's
 * check declared in @agentic/contracts ROUTE_IO. Only the Keychain and the downloader are seams.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type HttpRouteId } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { defaultSettings } from "./schema.js";
import { SettingsStore } from "./store.js";
import { repoDir, VoiceModelLibrary } from "./voice-models.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let ollama: ReturnType<typeof Bun.serve>;
let library: VoiceModelLibrary;
let token: string;
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "settings-route-io-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  ollama = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: [{ id: "qwen3:8b" }] }) });
  const settings = new SettingsStore(dataDir);
  const s = defaultSettings();
  s.endpoints = { ollama: { baseUrl: `http://127.0.0.1:${ollama.port}/v1`, profile: "ollama" } };
  expect(settings.save(s).ok).toBe(true);
  library = new VoiceModelLibrary({ env: { HF_HUB_CACHE: join(dataDir, "hf") }, downloader: { download: () => Promise.resolve() } });
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, {
    settings,
    env: { ...process.env },
    keyStatus: () => "missing",
    setKey: () => Promise.resolve({ ok: true }),
    voiceModels: library,
  });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await library.settled();
  await server.stop(true);
  await ollama.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(id: HttpRouteId, path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost", "content-type": "application/json", ...(init.headers as Record<string, string> | undefined) },
  });
  const check = checkReply(id, res.status, res.status === 204 ? undefined : await res.json());
  expect(check).toMatchObject({ ok: true });
  return check.ok ? check.data : undefined;
}

test("every settings route the overlay calls answers what ROUTE_IO declares", async () => {
  const view = (await call("settings.view", "/settings")) as { settings: unknown; revision?: string };
  expect(typeof view.revision).toBe("string");
  await call("settings.save", "/settings", { method: "PUT", headers: { "if-match": `"${view.revision}"` }, body: JSON.stringify(view.settings) });
  // A key-shaped fake, built at run time.
  await call("settings.key", "/settings/key", { method: "POST", body: JSON.stringify({ provider: "openai", value: ["sk", "test", "0123456789abcdef"].join("-") }) });

  await call("settings.voice-models", "/settings/voice-models");
  await call("settings.voice-models-download", "/settings/voice-models/download", { method: "POST", body: JSON.stringify({ model: "kokoro-en" }) });
  const whisper = repoDir(join(dataDir, "hf"), "mlx-community/whisper-large-v3-turbo");
  mkdirSync(join(whisper, "blobs"), { recursive: true });
  writeFileSync(join(whisper, "blobs", "w"), "weights");
  await call("settings.voice-models-remove", "/settings/voice-models/remove", { method: "POST", body: JSON.stringify({ model: "whisper-large-v3-turbo" }) });

  expect(await call("settings.local-models", "/settings/local-models?endpoint=ollama")).toEqual({ reachable: true, models: ["qwen3:8b"] });
  const turns = (await call("settings.turns", "/settings/turns")) as { voice: { stt: unknown }; recentTurns: unknown };
  expect(typeof turns.voice.stt).toBe("string");
  expect(Array.isArray(turns.recentTurns)).toBe(true);
});
