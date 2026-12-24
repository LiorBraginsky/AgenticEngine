import { VOICE_LANGUAGES } from "@agentic/contracts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import type { HfSource } from "./catalog.js";
import { handleSettingsHttp } from "./http-routes.js";
import { SettingsStore } from "./store.js";
import { repoDir, VoiceModelLibrary } from "./voice-models.js";

let dataDir: string;
let cache: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
const downloads: HfSource[] = [];
let release: (() => void) | null = null;
let library: VoiceModelLibrary;
let draining = false;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "voice-models-http-"));
  cache = join(dataDir, "hf");
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const voiceModels = (library = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: cache },
    downloader: {
      download(source) {
        downloads.push(source);
        if (draining) return Promise.resolve();
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    },
  }));
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { keyStatus: () => "missing", voiceModels });
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  draining = true;
  release?.();
  await library.settled();
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

const base = () => `http://127.0.0.1:${PORT}/settings/voice-models`;
const auth = () => ({ authorization: `Bearer ${token}` });

interface View {
  canDownload: boolean;
  inUse: string[];
  helpers: { id: string }[];
  states: Record<string, { state: string; bytes?: number }>;
}

test("GET needs the token; a foreign Origin is refused", async () => {
  expect((await fetch(base())).status).toBe(401);
  expect((await fetch(base(), { headers: { ...auth(), origin: "http://evil.example" } })).status).toBe(403);
  expect((await fetch(`${base()}/download`, { method: "POST", body: "{}" })).status).toBe(401);
});

test("GET lists every model and helper with its state and the ids in use", async () => {
  const d = repoDir(cache, "mlx-community/Kokoro-82M-bf16");
  mkdirSync(join(d, "blobs"), { recursive: true });
  mkdirSync(join(d, "refs"), { recursive: true });
  mkdirSync(join(d, "snapshots", "abcdef1"), { recursive: true });
  writeFileSync(join(d, "blobs", "x"), "weights");
  symlinkSync(join(d, "blobs", "x"), join(d, "snapshots", "abcdef1", "model.safetensors"));
  writeFileSync(join(d, "refs", "main"), "abcdef1");

  const res = await fetch(base(), { headers: { ...auth(), origin: "tauri://localhost" } });
  expect(res.status).toBe(200);
  expect(res.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
  const v = (await res.json()) as View;
  expect(v.canDownload).toBe(true);
  expect(v.inUse).toContain("parakeet-tdt-0.6b-v3");
  expect(v.inUse).not.toContain("parakeet-tdt-0.6b-v3-uk");
  expect(v.inUse).not.toContain("holos-uk");
  expect(v.inUse).not.toContain("qwen3-tts-ru");
  expect(v.helpers.map((h) => h.id)).toEqual(["silero-vad", "smart-turn-v3"]);
  expect(v.states["kokoro-en"]?.state).toBe("installed");
  expect(v.states["macos-say"]?.state).toBe("builtin");
  expect(v.states["parakeet-tdt-0.6b-v3-uk"]?.state).toBe("missing");
  expect(v.states["silero-vad"]?.state).toBe("missing");
});

test("POST download: unknown model → 400; bad JSON → 400; GET on it → 405", async () => {
  const post = (body: string) => fetch(`${base()}/download`, { method: "POST", headers: { ...auth(), "content-type": "application/json" }, body });
  expect((await post(JSON.stringify({ model: "../../etc" }))).status).toBe(400);
  expect((await post("not json")).status).toBe(400);
  expect((await fetch(`${base()}/download`, { headers: auth() })).status).toBe(405);
  expect(downloads.length).toBe(0);
});

test("POST download queues it: 202, the state turns downloading, the downloader gets the catalogue source", async () => {
  const res = await fetch(`${base()}/download`, {
    method: "POST",
    headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify({ model: "parakeet-tdt-0.6b-v3-uk" }),
  });
  expect(res.status).toBe(202);
  const v = (await res.json()) as View;
  expect(v.states["parakeet-tdt-0.6b-v3-uk"]?.state).toBe("downloading");
  expect(downloads[0]?.repo).toBe("ihnatov-yuri/parakeet-tdt-0.6b-v3-uk");
  expect(downloads[0]?.include).toContain("model.safetensors");
});

test("remove: needs the token, refuses a model in use, a helper and an unknown id, deletes only that model's folder", async () => {
  const remove = (model: unknown, headers: Record<string, string> = { ...auth(), origin: "tauri://localhost" }) =>
    fetch(`${base()}/remove`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ model }) });
  expect((await remove("whisper-large-v3-turbo", {})).status).toBe(401);
  expect((await remove("whisper-large-v3-turbo", { ...auth(), origin: "http://evil.example" })).status).toBe(403);

  const whisper = repoDir(cache, "mlx-community/whisper-large-v3-turbo");
  const other = repoDir(cache, "someone/else");
  mkdirSync(join(whisper, "blobs"), { recursive: true });
  mkdirSync(join(other, "blobs"), { recursive: true });
  writeFileSync(join(whisper, "blobs", "w"), "weights");

  const view = (await (await fetch(base(), { headers: auth() })).json()) as View;
  const sttInUse = view.inUse[0]!;
  const r1 = await remove(sttInUse);
  expect(r1.status).toBe(409);
  expect(((await r1.json()) as { error: string }).error).toBe("in_use");
  expect((await remove("silero-vad")).status).toBe(409);
  expect((await remove("macos-say")).status).toBe(409);
  expect((await remove("../../etc")).status).toBe(400);

  const ok = await remove("whisper-large-v3-turbo");
  expect(ok.status).toBe(200);
  const { existsSync } = await import("node:fs");
  expect(existsSync(whisper)).toBe(false);
  expect(existsSync(other)).toBe(true);
});

test("GET /settings/turns: token and Origin gated; says who answers now", async () => {
  const url = `http://127.0.0.1:${PORT}/settings/turns`;
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: { ...auth(), origin: "http://evil.example" } })).status).toBe(403);
  const res = await fetch(url, { headers: { ...auth(), origin: "tauri://localhost" } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { whoAnswers: { agent: string; brain: string | null }; voice: { stt: string; tts: Record<string, string> }; recentTurns: unknown[] };
  expect(body.whoAnswers).toEqual({ agent: "mock", brain: null });
  expect(typeof body.voice.stt).toBe("string");
  expect(Object.keys(body.voice.tts).sort()).toEqual([...VOICE_LANGUAGES].sort());
  expect(Array.isArray(body.recentTurns)).toBe(true);
});

test("saving settings that choose a missing model queues its download, even with voice off", async () => {
  const settingsUrl = `http://127.0.0.1:${PORT}/settings`;
  const got = (await (await fetch(settingsUrl, { headers: auth() })).json()) as {
    settings: { voice: { enabled: boolean; stt: string; tts: { default: string; languages: Record<string, string> } } };
  };
  const next = structuredClone(got.settings);
  next.voice.enabled = false;
  next.voice.stt = "whisper-large-v3-turbo";
  next.voice.tts.languages["en"] = "macos-say";
  const put = await fetch(settingsUrl, {
    method: "PUT",
    headers: { ...auth(), "content-type": "application/json" },
    body: JSON.stringify(next),
  });
  expect(put.status).toBe(200);
  const v = (await (await fetch(base(), { headers: auth() })).json()) as View;
  expect(["queued", "downloading"]).toContain(v.states["whisper-large-v3-turbo"]?.state ?? "none");
  expect(v.states["macos-say"]?.state).toBe("builtin");
});

test("POST download also tries a fallen-back voice again: after its files are asked for, and even where nothing can be downloaded", async () => {
  const steps: string[] = [];
  const fallback = { lang: "en", model: "kokoro-en", fallback: "macos-say", why: "OSError", during: "loading" as const, trying: true };
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: cache } });
  const ask = lib.request.bind(lib);
  lib.request = (id) => { steps.push(`files ${id}`); return ask(id); };
  const settings = new SettingsStore(dataDir);
  const post = (retried: boolean): Promise<Response> => handleSettingsHttp(
    new Request("http://127.0.0.1:7777/settings/voice-models/download", { method: "POST", headers: { ...auth(), host: "127.0.0.1:7777", "content-type": "application/json" }, body: JSON.stringify({ model: "kokoro-en" }) }),
    7777,
    {
      tokenStore: new TokenStore(dataDir),
      settings,
      bootLayer: { applied: [], overriddenByEnv: [] },
      appliedSettings: () => settings.get(),
      env: {},
      keyStatus: () => "missing",
      voiceModels: lib,
      voiceHealth: () => ({ fallbacks: [fallback], loaded: ["holos-uk"] }),
      retryVoice: (id) => { steps.push(`voice ${id}`); return retried; },
    },
  );
  const res = await post(true);
  expect(res.status).toBe(202);
  expect(await res.json()).toMatchObject({ fallbacks: [fallback], loadedVoices: ["holos-uk"] });
  expect(steps).toEqual(["files kokoro-en", "voice kokoro-en"]);
  expect((await post(false)).status).toBe(409);
});
