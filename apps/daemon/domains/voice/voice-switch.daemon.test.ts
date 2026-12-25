import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "@agentic/kernel";
import { VoiceModelLibrary } from "../settings/index.js";
import { liveVoiceHubs, type VoiceHub } from "./hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");

let dataDir: string;
let prevDataDir: string | undefined;
let daemon: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let hub: VoiceHub;
const asked: string[] = [];
const ended: string[] = [];
let library: VoiceModelLibrary;
let arrive: () => void = () => undefined;
const arrived = new Promise<void>((r) => {
  arrive = r;
});

function putOnDisk(repo: string): void {
  const at = join(dataDir, "hub", `models--${repo.replace("/", "--")}`);
  const sha = "0123456789abcdef0123456789abcdef01234567";
  for (const sub of ["refs", `snapshots/${sha}/mlx`, `snapshots/${sha}/pokka-q8/assets`, `snapshots/${sha}/pokka-q8/voices/presets`]) mkdirSync(join(at, sub), { recursive: true });
  writeFileSync(join(at, "refs", "main"), sha);
  const pokka = ["config.json", "frontend-pin.json", "model.safetensors", "tokenizer-v5.json", "assets/en_us.json.gz", "voices/voices.json", "voices/ATTRIBUTION.md", "voices/presets/uk.safetensors"].map((f) => `pokka-q8/${f}`);
  for (const f of ["model.safetensors", "mlx/config.json", "mlx/model.safetensors", "mlx/voices.npz", ...pokka]) writeFileSync(join(at, "snapshots", sha, f), "x");
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "voice-switch-"));
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const env: Record<string, string | undefined> = {
    ...process.env,
    LLM_PROVIDER: "mock",
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
  };
  delete env["AGENTIC_VOICE"];
  const before = new Set(liveVoiceHubs);
  const { startDaemon } = await import("../../src/index.js");
  library = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: join(dataDir, "hub") },
    downloader: { download: async (source, signal) => {
      asked.push(source.repo);
      if (/ZONOS3|Qwen3/.test(source.repo)) {
        await new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true })).finally(() => ended.push(source.repo));
      }
      await arrived;
      putOnDisk(source.repo);
    } },
  });
  daemon = startDaemon(0, undefined, undefined, null, {
    env,
    keyStatus: () => "missing",
    voiceModels: library,
  });
  token = new TokenStore(dataDir).token();
  const mine = [...liveVoiceHubs].find((h) => !before.has(h));
  if (!mine) throw new Error("the daemon's voice hub was not found");
  hub = mine;
});

afterAll(async () => {
  await daemon.stop(true);
  if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prevDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

async function waitFor(what: string, cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

async function upgrade(o: { token?: string; origin?: string }): Promise<number> {
  const headers: Record<string, string> = o.origin !== undefined ? { Origin: o.origin } : {};
  const opened = await new Promise<boolean>((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/voice`, { headers, ...(o.token !== undefined ? { protocols: [o.token] } : {}) });
    const timer = setTimeout(() => {
      ws.close();
      done(false);
    }, 3000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      ws.addEventListener("close", () => done(true));
      ws.close();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      done(false);
    });
  });
  if (opened) return 101;
  const res = await fetch(`http://127.0.0.1:${daemon.port}/voice`, {
    headers: {
      ...headers,
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
      "Sec-WebSocket-Version": "13",
      ...(o.token !== undefined ? { "Sec-WebSocket-Protocol": o.token } : {}),
    },
  });
  await res.arrayBuffer();
  return res.status;
}

async function setVoice(enabled: boolean, more: Record<string, unknown> = {}): Promise<void> {
  const call = (method: "GET" | "PUT", body?: unknown) =>
    fetch(`http://127.0.0.1:${daemon.port}/settings`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: ORIGIN },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const view = (await (await call("GET")).json()) as { settings: { voice: Record<string, unknown> } & Record<string, unknown> };
  const res = await call("PUT", { ...view.settings, voice: { ...view.settings.voice, ...more, enabled } });
  await res.arrayBuffer();
  expect(res.status).toBe(200);
}

interface OpenVoice {
  ws: WebSocket;
  frames: ServerMessage[];
  closed: Promise<{ code: number }>;
}

function openVoice(): Promise<OpenVoice> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}/voice`, { headers: { Origin: ORIGIN }, protocols: [token] });
    const frames: ServerMessage[] = [];
    ws.addEventListener("message", (e: MessageEvent) => {
      if (typeof e.data !== "string") return;
      const m = parseServerMessage(e.data);
      if (m) frames.push(m);
    });
    const closed = new Promise<{ code: number }>((r) => ws.addEventListener("close", (e) => r({ code: (e as CloseEvent).code })));
    const timer = setTimeout(() => rej(new Error("open timeout")), 3000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      res({ ws, frames, closed });
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rej(new Error("ws error"));
    });
  });
}

const gone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe("/voice follows Settings → Voice", () => {
  test("voice off at start: the upgrade is refused with 404; the token and Origin gates answer as before", async () => {
    expect(hub.enabled).toBe(false);
    expect(await upgrade({ token, origin: ORIGIN })).toBe(404);
    expect(await upgrade({ origin: ORIGIN })).toBe(401);
    expect(await upgrade({ token: "not-the-token", origin: ORIGIN })).toBe(401);
    expect(await upgrade({ token, origin: "https://evil.example" })).toBe(403);
    expect(await upgrade({ token })).toBe(403);
  });

  test("switched on: accepted, no restart; switched off with a session open: socket closed, worker gone, no voice_disabled; refused again; on again: accepted", async () => {
    expect(asked).toEqual([]);
    await setVoice(true);
    await waitFor("the first missing model to be asked for", () => asked.length === 1);
    const early = await openVoice();
    early.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await waitFor("the error that a model is missing", () => early.frames.some((m) => m.type === "voice_error" && m.code === "model_missing"));
    early.ws.close();
    await early.closed;
    arrive();
    await waitFor("the other missing models to be asked for", () => asked.length === 4);
    expect(asked).toEqual(["mlx-community/whisper-large-v3-turbo", "bgub/pokka", "mlx-community/silero-vad", "mlx-community/smart-turn-v3"]);
    expect(await upgrade({ token, origin: ORIGIN })).toBe(101);

    const v = await openVoice();
    v.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await waitFor("listening", () => v.frames.some((m) => m.type === "voice_state" && m.state === "listening"), 15_000);
    const pid = hub.stats().workerPid;
    expect(pid).toBeDefined();

    await setVoice(true, { mode: "manual", tts: { languages: { en: "pokka", uk: "holos-uk" } } });
    await waitFor("a voice chosen during the talk to load once it is here", () => hub.voiceHealth().loaded.includes("holos-uk"));
    expect(asked).toHaveLength(5);

    await setVoice(true, { mode: "manual", tts: { languages: { en: "zonos3-mini", uk: "holos-uk" } } });
    await waitFor("the next voice to start downloading", () => asked.length === 6);
    library.stop("zonos3-mini");
    await library.settled();
    await new Promise<void>((r) => setImmediate(r));
    expect(hub.voiceHealth().fallbacks).toEqual([]);
    await setVoice(true, { mode: "manual", tts: { languages: { en: "pokka", uk: "holos-uk" } } });

    await setVoice(false);
    const { code } = await v.closed;
    expect(code).toBe(1000);
    expect(v.frames.filter((m) => m.type === "voice_error" || (m.type === "voice_state" && m.state === "error"))).toEqual([]);
    expect(hub.stats()).toStrictEqual({ sessions: 0, workerPid: undefined, idleTimer: false });
    await waitFor("the worker process to exit", () => gone(pid!));
    expect(await upgrade({ token, origin: ORIGIN })).toBe(404);
    expect(await upgrade({ origin: ORIGIN })).toBe(401);
    expect(await upgrade({ token, origin: "https://evil.example" })).toBe(403);

    await setVoice(true);
    expect(await upgrade({ token, origin: ORIGIN })).toBe(101);
    const again = await openVoice();
    again.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await waitFor("listening again", () => again.frames.some((m) => m.type === "voice_state" && m.state === "listening"), 15_000);
    again.ws.close();
    await again.closed;
    await setVoice(false);
    await waitFor("the hub to let go", () => hub.stats().sessions === 0 && hub.stats().workerPid === undefined);
  }, 40_000);

  test("a socket open without a session yet is closed too when voice is switched off", async () => {
    await setVoice(true);
    const v = await openVoice();
    await setVoice(false);
    expect((await v.closed).code).toBe(1000);
    expect(v.frames).toEqual([]);
  });

  test("a daemon that stops ends its running download", async () => {
    library.request("qwen3-tts-ru");
    await waitFor("the download to run", () => asked.some((r) => r.includes("Qwen3")));
    await daemon.stop(true);
    expect(ended).toHaveLength(2);
  });
});
