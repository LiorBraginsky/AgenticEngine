/**
 * Headless Claude Code end to end (spec claude-code-headless-voice, gate 2 producer → consumer):
 * a REAL daemon with no engine-voice channel, a real `/voice` socket with the Python worker in
 * --fake mode, and a fake `claude` executable (stream-json in/out) found via AGENTIC_CLAUDE_BIN.
 * Every wait is event-driven with a deadline; no fixed sleeps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../memory/token-store.js";
import { fakeClaudeBinary } from "./fixtures/fake-claude-bin.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../voice-worker/voice_worker.py");
const ENV_KEYS = [
  "AGENTIC_DATA_DIR",
  "LLM_PROVIDER",
  "EMBEDDING_PROVIDER",
  "AGENTIC_VOICE",
  "AGENTIC_VOICE_PREWARM",
  "AGENTIC_VOICE_WORKER_CMD",
  "AGENTIC_VOICE_IDLE_MS",
  "AGENTIC_CLAUDE_BIN",
];

let server: ReturnType<typeof import("../index.js").startDaemon>;
let PORT: number;
let token: string;
let dataDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  dataDir = mkdtempSync(join(tmpdir(), "headless-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  process.env.AGENTIC_CLAUDE_BIN = fakeClaudeBinary(dataDir);
  const { startDaemon } = await import("../index.js");
  server = startDaemon(0);
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function until<T>(get: () => T | undefined, what: string, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}

test("no channel: target Claude Code → headless claude answers, Engine speaks it; nothing reaches the brain", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/voice`, { headers: { Origin: ORIGIN }, protocols: [token] });
  ws.binaryType = "arraybuffer";
  const messages: ServerMessage[] = [];
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") return;
    const m = parseServerMessage(e.data);
    if (!m) throw new Error("daemon sent a frame outside the voice-wire contract");
    messages.push(m);
  });
  await new Promise<void>((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", () => rej(new Error("voice ws error")));
  });
  const find = <T extends ServerMessage["type"]>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true) =>
    until(() => messages.find((m) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>)) as Extract<ServerMessage, { type: T }> | undefined, type);
  const send = (o: unknown) => ws.send(JSON.stringify(o));
  const mic = (amplitude: number, secs: number) => {
    for (let i = 0; i < Math.round(secs * 10); i++) ws.send(new Int16Array(1600).fill(amplitude));
  };

  send({ type: "voice_start", reply_lang: "auto" });
  await find("voice_state", (m) => m.state === "listening");
  send({ type: "voice_target", target: "claude_code" });
  // The binary exists, so a turn can be forwarded with no channel connected.
  await find("bridge_status", (m) => m.target === "claude_code" && m.connected);

  mic(5000, 1.0);
  mic(0, 0.5);
  const bt = await find("bridge_turn");
  expect(bt.text).toMatch(/fake transcript \d+ samples/);
  const started = await find("speak_started", (m) => m.turn_id.startsWith("cc-"));
  await find("speak_done", (m) => m.turn_id === started.turn_id);
  const said = messages.flatMap((m) => (m.type === "speak_text" && m.turn_id === started.turn_id ? [m.text] : []));
  expect(said).toEqual(["Done.", `You said ${bt.text.length} characters.`]);
  expect(messages.some((m) => m.type === "user_turn")).toBe(false);
  expect(messages.some((m) => m.type === "voice_error")).toBe(false);
  expect(existsSync(join(dataDir, "claude-workspace", "fake-claude-record.json"))).toBe(true);

  await new Promise<void>((res) => {
    ws.addEventListener("close", () => res());
    ws.close();
  });
}, 20_000);
