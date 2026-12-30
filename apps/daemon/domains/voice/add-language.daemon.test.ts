import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TokenStore } from "@agentic/kernel";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/index.js";
import { VoiceModelLibrary } from "../settings/index.js";
import { liveVoiceHubs, type VoiceHub } from "./hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const HEAR_REQUESTS = 'while IFS= read -r line; do printf "%s\\n" "$line" >> "$0"; printf "%s\\n" "$line"; done | python3 "$1" --fake';
const DONE = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const SHA = "0123456789abcdef0123456789abcdef01234567";
const ADDED = "Done, I hear Polish now.";

function brainThatAddsPolish(requests: ModelRequest[]): ModelClient {
  return {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      if (requests.length === 1) {
        yield { type: "tool_call", call: { id: "a1", name: "add_language", input: { language: "pl" } } };
        yield DONE("tool_use");
      } else {
        yield { type: "text", delta: ADDED };
        yield DONE("end");
      }
    },
  };
}

const requests: ModelRequest[] = [];

let dataDir: string;
let requestLog: string;
let prevDataDir: string | undefined;
let daemon: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
let hub: VoiceHub;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "add-language-"));
  requestLog = join(dataDir, "worker-requests.jsonl");
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, voice: { enabled: true, stt: "whisper-large-v3-turbo", tts: { languages: { en: "kokoro-en" } } } }));
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const env: Record<string, string | undefined> = {
    ...process.env,
    EMBEDDING_PROVIDER: "none",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["sh", "-c", HEAR_REQUESTS, requestLog, FAKE_WORKER]),
  };
  env["AGENTIC_VOICE"] = "1";
  const before = new Set(liveVoiceHubs);
  const { startDaemon } = await import("../../src/index.js");
  daemon = startDaemon(0, undefined, undefined, null, { env, brainModel: brainThatAddsPolish(requests), keyStatus: () => "missing" });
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

async function waitFor(what: string, cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

async function open(path: string, port = daemon.port, as = token): Promise<{ ws: WebSocket; frames: string[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Origin: ORIGIN }, protocols: [as] });
  const frames: string[] = [];
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") frames.push(e.data);
  });
  await waitFor(`the socket ${path}`, () => ws.readyState === WebSocket.OPEN);
  return { ws, frames };
}

async function setVoice(change: Record<string, unknown>): Promise<void> {
  const url = `http://127.0.0.1:${daemon.port}/settings`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", origin: ORIGIN };
  const view = (await (await fetch(url, { headers })).json()) as { settings: { voice: Record<string, unknown> } };
  const res = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ ...view.settings, voice: { ...view.settings.voice, ...change } }) });
  await res.arrayBuffer();
  expect(res.status).toBe(200);
}

interface Asked { op: string; added?: string[] }

const asked = (): Asked[] => (existsSync(requestLog) ? readFileSync(requestLog, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as Asked) : []).filter((r) => r.op === "load" || r.op === "stt");
const saved = (): { mode?: string; tts: { languages: Record<string, string> } } => (JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { voice: { mode?: string; tts: { languages: Record<string, string> } } }).voice;

test("asked to add Polish, the open conversation hears it from the next phrase; other settings load nothing, and removing it acts at once too", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.flatMap((f) => parseServerMessage(f) ?? []);
  const turns = () => messages().filter((m) => m.type === "user_turn");
  const speak = async () => {
    const before = turns().length;
    for (const [amplitude, frames] of [[5000, 10], [0, 5]] as const) for (let i = 0; i < frames; i++) voice.ws.send(new Int16Array(1600).fill(amplitude));
    await waitFor("the phrase to be heard", () => turns().length > before);
    return turns().at(-1)!.turn_id;
  };
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
  await waitFor("listening", () => messages().some((m) => m.type === "voice_state" && m.state === "listening"));
  const { workerPid } = hub.stats();
  const session = await open("/");

  const turnId = await speak();
  voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turnId, client_session_id: "spoken" }));
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "Add Polish, please", client_session_id: "spoken" }));
  await waitFor("the reply", () => session.frames.some((f) => f.includes(ADDED)));
  voice.ws.send(JSON.stringify({ type: "speak", turn_id: turnId, text: ADDED }));
  await waitFor("the reply to be spoken", () => messages().some((m) => m.type === "speak_done" && m.turn_id === turnId));

  expect(requests[0]!.tools?.map((t) => t.name)).toContain("add_language");
  expect(JSON.stringify(requests[1]!.messages)).toContain("next phrase");
  expect(saved()).toMatchObject({ mode: "easy", tts: { languages: { en: "kokoro-en", pl: "pokka" } } });
  expect(messages()).toContainEqual({ type: "activity", turn_id: turnId, label: "Adding a language…" });

  await speak();
  const inOrder = asked();
  const next = inOrder.findLastIndex((r) => r.op === "stt");
  expect(inOrder.slice(0, next).findLast((r) => r.op === "load")?.added).toEqual(["en", "pl"]);
  const loads = () => asked().filter((r) => r.op === "load").map((r) => r.added);
  expect(loads()).toEqual([["en"], ["en", "pl"]]);

  await setVoice({ speed: "fast", replyLanguage: "en", silenceMinutes: 5, speakers: { pokka: "en-gb-m" } });
  await speak();
  expect(loads()).toHaveLength(2);

  await setVoice({ tts: { languages: { en: "kokoro-en" } } });
  await speak();
  expect(loads()).toEqual([["en"], ["en", "pl"], ["en"]]);

  const states = messages().flatMap((m) => (m.type === "voice_state" ? [m.state] : []));
  expect(states.slice(states.indexOf("listening"))).not.toContain("loading");
  expect(messages().filter((m) => m.type === "voice_error" || m.type === "voice_end")).toEqual([]);
  expect(hub.stats().workerPid).toBe(workerPid);
  voice.ws.close();
  session.ws.close();
}, 30_000);

test("a voice that is not on disk starts to download, and Engine is told so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "add-language-fetch-"));
  const whisper = join(dir, "hub", "models--mlx-community--whisper-large-v3-turbo");
  mkdirSync(join(whisper, "refs"), { recursive: true });
  mkdirSync(join(whisper, "snapshots", SHA), { recursive: true });
  writeFileSync(join(whisper, "refs", "main"), SHA);
  for (const f of ["config.json", "weights.safetensors"]) writeFileSync(join(whisper, "snapshots", SHA, f), "x");
  writeFileSync(join(dir, "settings.json"), readFileSync(join(dataDir, "settings.json")));
  const fetched: string[] = [];
  const voiceModels = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: join(dir, "hub") },
    downloader: { download: (source, signal) => {
      fetched.push(source.repo);
      return new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true }));
    } },
  });
  const typed: ModelRequest[] = [];
  process.env.AGENTIC_DATA_DIR = dir;
  const { startDaemon } = await import("../../src/index.js");
  const env = { ...process.env, EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]) };
  const other = startDaemon(0, undefined, undefined, null, { env, brainModel: brainThatAddsPolish(typed), keyStatus: () => "missing", voiceModels });
  try {
    expect(fetched).toEqual([]);
    const session = await open("/", other.port, new TokenStore(dir).token());
    session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "Add Polish, please", client_session_id: "typed" }));
    await waitFor("the reply", () => session.frames.some((f) => f.includes(ADDED)));
    expect(JSON.stringify(typed[1]!.messages)).toMatch(/Pokka[^.]*MB\), its voice, is downloading/);
    expect(fetched).toEqual(["bgub/pokka"]);
    session.ws.close();
  } finally {
    await other.stop(true);
    process.env.AGENTIC_DATA_DIR = dataDir;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
