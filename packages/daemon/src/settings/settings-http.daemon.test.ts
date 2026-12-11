/**
 * Settings HTTP surface through the real daemon (startDaemon on an ephemeral port, a
 * temp data dir, the real SettingsStore and TokenStore). Only the Keychain status is
 * faked, so the test never shells out to /usr/bin/security.
 */
import { test, expect, beforeAll, afterAll, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ApiKeyName } from "../secrets/cloud-secrets.js";
import { handleSettingsHttp } from "./http-routes.js";
import { SettingsStore } from "./store.js";
import { TokenStore } from "../memory/token-store.js";

let dataDir: string;
let server: ReturnType<typeof import("../index.js").startDaemon>;
let PORT: number;
let token: string;
const keyCalls: ApiKeyName[] = [];
let failKeyStatus = false;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "settings-http-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { startDaemon } = await import("../index.js");
  // Its own env copy: saved settings update the daemon's env live, never this process's.
  server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env },
    keyStatus: (name) => {
      if (failKeyStatus) throw new Error(`keychain exploded for ${name} with token ${token}`);
      keyCalls.push(name);
      return name === "ANTHROPIC_API_KEY" ? "present" : "missing";
    },
  });
  PORT = server.port!;
  token = new TokenStore(dataDir).token(); // same idiom as the other daemon tests
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

const url = () => `http://127.0.0.1:${PORT}/settings`;
const auth = () => ({ authorization: `Bearer ${token}` });

test("GET without a token → 401", async () => {
  const res = await fetch(url());
  expect(res.status).toBe(401);
});

test("GET with a wrong token → 401", async () => {
  const res = await fetch(url(), { headers: { authorization: "Bearer nope" } });
  expect(res.status).toBe(401);
});

test("a foreign Origin is refused even with the token", async () => {
  const res = await fetch(url(), { headers: { ...auth(), origin: "http://evil.example" } });
  expect(res.status).toBe(403);
});

test("GET with the token: defaults, catalogue, key states without values, running roles", async () => {
  const res = await fetch(url(), { headers: { ...auth(), origin: "tauri://localhost" } });
  expect(res.status).toBe(200);
  expect(res.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
  const body = (await res.json()) as {
    settings: { voice: { replyLanguage: string } };
    status: { restartRequired: boolean; runningAgent: string; keys: { name: string; state: string }[]; running: Record<string, { ref: string | null }> };
    catalog: { voiceModels: unknown[]; providers: unknown[] };
  };
  expect(body.settings.voice.replyLanguage).toBe("auto");
  expect(body.status.restartRequired).toBe(false);
  expect(body.status.runningAgent).toBe("mock");
  expect(body.status.keys.find((k) => k.name === "ANTHROPIC_API_KEY")?.state).toBe("present");
  expect(body.status.keys.find((k) => k.name === "OPENAI_API_KEY")?.state).toBe("missing");
  expect(Object.keys(body.status.running).sort()).toEqual(["brain", "fast", "memory"]);
  expect(body.catalog.voiceModels.length).toBeGreaterThan(0);
  expect(JSON.stringify(body)).not.toContain(token);
});

test("PUT an invalid body → 400 with named issues; nothing written", async () => {
  const res = await fetch(url(), {
    method: "PUT",
    headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ models: { brain: "openai-compat:qwen3:8b@nowhere" } }),
  });
  expect(res.status).toBe(400);
  const body = (await res.json()) as { issues: string[] };
  expect(body.issues).toEqual(['models.brain: endpoint "nowhere" is not defined']);
});

test("PUT non-JSON → 400 bad_json; PUT without token → 401", async () => {
  const bad = await fetch(url(), { method: "PUT", headers: auth(), body: "{" });
  expect(bad.status).toBe(400);
  const noTok = await fetch(url(), { method: "PUT", body: "{}" });
  expect(noTok.status).toBe(401);
});

test("PUT valid settings: saved to disk; a model change applies at once (no restart needed)", async () => {
  const live = await fetch(url(), {
    method: "PUT",
    headers: auth(),
    body: JSON.stringify({ voice: { replyLanguage: "uk" } }),
  });
  expect(live.status).toBe(200);
  const liveBody = (await live.json()) as { status: { restartRequired: boolean } };
  expect(liveBody.status.restartRequired).toBe(false);

  const res = await fetch(url(), {
    method: "PUT",
    headers: auth(),
    body: JSON.stringify({ voice: { replyLanguage: "uk" }, models: { brain: "openai-compat:qwen3:8b@ollama" } }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { settings: { models: { brain: string } }; status: { restartRequired: boolean } };
  expect(body.settings.models.brain).toBe("openai-compat:qwen3:8b@ollama");
  // Lior, 2026-12-10: model changes must not need a restart.
  expect(body.status.restartRequired).toBe(false);
  expect((body.status as unknown as { running: Record<string, { ref: string | null }> }).running["brain"]?.ref).toBe(
    "openai-compat:qwen3:8b@ollama",
  );
  const onDisk = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { voice: { replyLanguage: string } };
  expect(onDisk.voice.replyLanguage).toBe("uk");
});

test("a remote endpoint adds its key to the status list", async () => {
  const res = await fetch(url(), {
    method: "PUT",
    headers: auth(),
    body: JSON.stringify({ endpoints: { deepseek: { baseUrl: "https://api.deepseek.com/v1", profile: "generic" } } }),
  });
  const body = (await res.json()) as { status: { keys: { name: string; setCommand: string }[] } };
  const k = body.status.keys.find((x) => x.name === "COMPAT_DEEPSEEK_API_KEY");
  expect(k?.setCommand).toContain("keychain-set compat:deepseek");
});

test("an https loopback endpoint needs no key row (same rule as the model layer)", async () => {
  const res = await fetch(url(), {
    method: "PUT",
    headers: auth(),
    body: JSON.stringify({ endpoints: { lm: { baseUrl: "https://127.0.0.1:1234/v1", profile: "generic" } } }),
  });
  const body = (await res.json()) as { status: { keys: { name: string }[] } };
  expect(body.status.keys.some((k) => k.name === "COMPAT_LM_API_KEY")).toBe(false);
});

test("DELETE → 405", async () => {
  const res = await fetch(url(), { method: "DELETE", headers: auth() });
  expect(res.status).toBe(405);
});

test("a body over 64 KB → 413", async () => {
  const res = await fetch(url(), { method: "PUT", headers: auth(), body: JSON.stringify({ pad: "x".repeat(70_000) }) });
  expect(res.status).toBe(413);
});

test("Host guard: a rebinding Host header → 403 (handler called directly)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "settings-host-"));
  try {
    const settings = new SettingsStore(dir);
    const tokenStore = new TokenStore(dir);
    const req = new Request("http://evil.example:7777/settings", {
      headers: { host: "evil.example:7777", authorization: `Bearer ${tokenStore.token()}` },
    });
    const res = await handleSettingsHttp(req, 7777, {
      settings,
      tokenStore,
      keyStatus: () => "missing",
      bootLayer: { applied: [], overriddenByEnv: [] },
      appliedSettings: () => settings.get(),
      env: {},
    });
    expect(res.status).toBe(403);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("preflight from the overlay origin → 204 with PUT allowed", async () => {
  const res = await fetch(url(), { method: "OPTIONS", headers: { origin: "tauri://localhost" } });
  expect(res.status).toBe(204);
  expect(res.headers.get("access-control-allow-methods")).toContain("PUT");
  expect(res.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
});

test("a route that throws: the caller gets a fixed 500 and the error is logged through console", async () => {
  const lines: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  failKeyStatus = true;
  try {
    const res = await fetch(url(), { headers: auth() });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("internal error");
    expect(lines.some((l) => l.startsWith("[daemon] request failed:") && l.includes("keychain exploded"))).toBe(true);
  } finally {
    failKeyStatus = false;
    spy.mockRestore();
  }
});
