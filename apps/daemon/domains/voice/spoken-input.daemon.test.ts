import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { ConversationReply } from "@agentic/contracts";
import { seedTestToken } from "../../src/test-token.js";
import type { ModelClient } from "../models/index.js";
import { liveVoiceHubs } from "./hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = ["AGENTIC_DATA_DIR", "LLM_PROVIDER", "EMBEDDING_PROVIDER", "AGENTIC_VOICE", "AGENTIC_VOICE_PREWARM", "AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_IDLE_MS", "AGENTIC_CLAUDE_BIN"];

let gate: Promise<void> = Promise.resolve();
let streams = 0;
let answer = "Heard you.";
const systems: string[] = [];
const brainModel: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream(req) {
    streams++;
    systems.push(req.system);
    await gate;
    yield { type: "text", delta: answer };
    yield { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
  },
};

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
let dataDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  dataDir = mkdtempSync(join(tmpdir(), "spoken-input-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "llm";
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  process.env.AGENTIC_CLAUDE_BIN = join(dataDir, "no-claude-here");
  token = seedTestToken(dataDir);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel });
  PORT = server.port!;
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function until<T>(get: () => T | undefined, what: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}

async function open(path: string): Promise<{ ws: WebSocket; frames: string[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`, { headers: { Origin: ORIGIN }, protocols: [token] });
  ws.binaryType = "arraybuffer";
  const frames: string[] = [];
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") frames.push(e.data);
  });
  await new Promise<void>((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", () => rej(new Error(`ws error on ${path}`)));
  });
  return { ws, frames };
}

test("a spoken turn's user message is stored as spoken, a typed one as typed", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!).filter((m) => m !== undefined);
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await until(() => messages().find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
  const session = await open("/");
  const ends = (): number => session.frames.filter((f) => (JSON.parse(f) as { type: string }).type === "session_end").length;

  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "typed words", client_session_id: "typed" }));
  await until(() => (ends() === 1 ? true : undefined), "typed turn");

  const beforeSpeech = Date.now();
  for (let i = 0; i < 10; i++) voice.ws.send(new Int16Array(1600).fill(5000));
  for (let i = 0; i < 5; i++) voice.ws.send(new Int16Array(1600).fill(0));
  const turn = await until(() => messages().find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"), "user_turn");
  const heardAt = Date.now();
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: "spoken" }));
  voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "spoken" }));
  await until(() => (ends() === 2 ? true : undefined), "spoken turn");
  const began = [...liveVoiceHubs].map((h) => h.spokenFrom("spoken")).find((at) => at !== undefined);
  expect(began).toBeGreaterThanOrEqual(beforeSpeech);
  expect(began).toBeLessThanOrEqual(heardAt);
  expect([...liveVoiceHubs].some((h) => h.spokenFrom("typed") !== undefined)).toBe(false);

  const res = await fetch(`http://127.0.0.1:${PORT}/memory/conversation`, { headers: { authorization: `Bearer ${token}` } });
  const users = ConversationReply.parse(await res.json()).messages.filter((m) => m.role === "user").reverse();
  expect(users.map((m) => [m.content, m.input])).toEqual([["typed words", "text"], [turn.text, "voice"]]);
  voice.ws.close();
  session.ws.close();
});

test("a spoken turn stays spoken when its voice socket closes before the reply ends", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!).filter((m) => m !== undefined);
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await until(() => messages().find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
  const session = await open("/");
  const ends = (): number => session.frames.filter((f) => (JSON.parse(f) as { type: string }).type === "session_end").length;

  for (let i = 0; i < 10; i++) voice.ws.send(new Int16Array(1600).fill(5000));
  for (let i = 0; i < 5; i++) voice.ws.send(new Int16Array(1600).fill(0));
  const turn = await until(() => messages().find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"), "user_turn");
  let release = (): void => {};
  gate = new Promise<void>((r) => (release = r));
  const started = streams;
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: "spoken-then-closed" }));
  voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "spoken-then-closed" }));
  await until(() => (streams > started ? true : undefined), "the reply started");
  voice.ws.close();
  await until(() => ([...liveVoiceHubs].every((h) => h.stats().sessions === 0) ? true : undefined), "voice session closed");
  release();
  await until(() => (ends() === 1 ? true : undefined), "spoken turn");

  const res = await fetch(`http://127.0.0.1:${PORT}/memory/conversation`, { headers: { authorization: `Bearer ${token}` } });
  const last = ConversationReply.parse(await res.json()).messages.find((m) => m.role === "user");
  expect([last?.content, last?.input]).toEqual([turn.text, "voice"]);
  session.ws.close();
});

test("the model is told whether the words were spoken or typed, also when the voice link comes after the words", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!).filter((m) => m !== undefined);
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await until(() => messages().find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
  const session = await open("/");
  const frames = (): { type: string; client_session_id?: string }[] => session.frames.map((f) => JSON.parse(f) as { type: string; client_session_id?: string });
  const ends = (): number => frames().filter((f) => f.type === "session_end").length;

  for (let i = 0; i < 10; i++) voice.ws.send(new Int16Array(1600).fill(5000));
  for (let i = 0; i < 5; i++) voice.ws.send(new Int16Array(1600).fill(0));
  const turn = await until(() => messages().find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"), "user_turn");
  systems.length = 0;
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: "late-link" }));
  await until(() => frames().find((f) => f.type === "session_ack"), "the turn reached the brain");
  voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "late-link" }));
  await until(() => (ends() === 1 ? true : undefined), "spoken turn");
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "typed words", client_session_id: "typed-after" }));
  await until(() => (ends() === 2 ? true : undefined), "typed turn");

  expect(systems.map((s) => [s.includes("The user SPOKE"), s.includes("The user TYPED")])).toEqual([[true, false], [false, true]]);
  voice.ws.close();
  session.ws.close();
});

test("the daemon tells the model which models listen and speak with the settings as they are now", async () => {
  const session = await open("/");
  const ends = (): number => session.frames.filter((f) => (JSON.parse(f) as { type: string }).type === "session_end").length;
  systems.length = 0;
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "which models are you?", client_session_id: "models" }));
  await until(() => (ends() === 1 ? true : undefined), "typed turn");
  expect(systems[0]).toContain('- Listening: "Whisper large-v3-turbo" (on this computer).');
  expect(systems[0]).toContain('- Speaking: English: "Pokka (one voice, 21 languages)" (on this computer).');
  session.ws.close();
});

test("words still on their way when the person ends the talk are known to have begun before it ended", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!).filter((m) => m !== undefined);
  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await until(() => messages().find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
  const [hub] = [...liveVoiceHubs];
  expect(hub!.spokenFrom("sent-late")).toBeUndefined();
  const beforeSpeech = Date.now();
  for (let i = 0; i < 10; i++) voice.ws.send(new Int16Array(1600).fill(5000));
  for (let i = 0; i < 5; i++) voice.ws.send(new Int16Array(1600).fill(0));
  await until(() => messages().find((m) => m.type === "user_turn"), "user_turn");
  expect(hub!.spokenFrom("sent-late")).toBeUndefined();
  const ended = Date.now();
  voice.ws.close();
  const began = await until(() => hub!.spokenFrom("sent-late"), "the words left behind");
  expect(began).toBeGreaterThanOrEqual(beforeSpeech);
  expect(began).toBeLessThanOrEqual(ended);
});

test("a voice conversation is held in the language Engine last spoke in, not in one it only wrote; a typed message is not held", async () => {
  const session = await open("/");
  const ends = (): number => session.frames.filter((f) => (JSON.parse(f) as { type: string }).type === "session_end").length;
  const type = async (id: string): Promise<void> => {
    const before = ends();
    session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "typed words", client_session_id: id }));
    await until(() => (ends() > before ? true : undefined), "typed turn");
  };
  const speak = async (id: string): Promise<void> => {
    const before = ends();
    const voice = await open("/voice");
    const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!).filter((m) => m !== undefined);
    voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await until(() => messages().find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
    for (let i = 0; i < 10; i++) voice.ws.send(new Int16Array(1600).fill(5000));
    for (let i = 0; i < 5; i++) voice.ws.send(new Int16Array(1600).fill(0));
    const turn = await until(() => messages().find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"), "user_turn");
    expect(turn.lang).toBe("en");
    session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: id }));
    voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: id }));
    await until(() => (ends() > before ? true : undefined), "spoken turn");
    voice.ws.close();
    await until(() => ([...liveVoiceHubs].every((h) => h.stats().sessions === 0) ? true : undefined), "voice session closed");
  };
  answer = "Привіт! Я вже переглянув твої листи, нічого термінового немає.";
  await speak("spoken-1");
  answer = "I have read your mail, nothing urgent there.";
  for (let i = 0; i < 3; i++) await type(`typed-${i}`);
  systems.length = 0;
  await speak("held");
  await type("typed-last");
  expect(systems.map((s) => s.includes("This spoken conversation is in Ukrainian."))).toEqual([true, false]);
  session.ws.close();
}, 20_000);
