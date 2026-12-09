/**
 * Voice model routes through the real daemon (startDaemon on an ephemeral port, the real
 * SettingsStore and TokenStore, the real VoiceModelLibrary over a temp HF cache). Only the
 * downloader is a stand-in, so no test touches the network.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "../memory/token-store.js";
import type { HfSource } from "./catalog.js";
import { repoDir, VoiceModelLibrary } from "./voice-models.js";

let dataDir: string;
let cache: string;
let server: ReturnType<typeof import("../index.js").startDaemon>;
let PORT: number;
let token: string;
const downloads: HfSource[] = [];
let release: (() => void) | null = null;
let library: VoiceModelLibrary;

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
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    },
  }));
  const { startDaemon } = await import("../index.js");
  server = startDaemon(0, undefined, undefined, null, { keyStatus: () => "missing", voiceModels });
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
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
  expect(v.inUse).toContain("parakeet-tdt-0.6b-v3-uk");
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
  expect(downloads[0]?.include).toContain("model*.safetensors*");
});
