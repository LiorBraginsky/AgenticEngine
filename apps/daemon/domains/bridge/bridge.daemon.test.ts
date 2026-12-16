/**
 * Claude Code bridge end to end (spec claude-code-voice-bridge, gate 2 producer → consumer):
 * the REAL engine-voice channel class (as Claude Code would drive it, JSON-RPC lines) connected to
 * a REAL daemon `/bridge`, and a real `/voice` socket with the Python worker in --fake mode.
 * Every wait is event-driven with a deadline; no fixed sleeps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../memory/token-store.js";
import { EngineVoiceChannel } from "./channel.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = ["AGENTIC_DATA_DIR", "LLM_PROVIDER", "EMBEDDING_PROVIDER", "AGENTIC_VOICE", "AGENTIC_VOICE_PREWARM", "AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_IDLE_MS", "AGENTIC_CLAUDE_BIN", "AGENTIC_EXTERNAL_AGENTS"];

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  const dataDir = mkdtempSync(join(tmpdir(), "bridge-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  process.env.AGENTIC_EXTERNAL_AGENTS = "1"; // the feature is off by default: on through the env switch
  // No headless Claude Code here: this file tests the channel path (a nonexistent explicit binary).
  process.env.AGENTIC_CLAUDE_BIN = join(dataDir, "no-claude");
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0);
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function until<T>(get: () => T | undefined, what: string, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

function upgradeHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    Upgrade: "websocket",
    Connection: "Upgrade",
    "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
    "Sec-WebSocket-Version": "13",
    ...extra,
  };
}

/** The channel as Claude Code sees it: lines out, lines in. */
function startChannel() {
  const lines: Record<string, unknown>[] = [];
  const channel = new EngineVoiceChannel({
    write: (l) => lines.push(JSON.parse(l) as Record<string, unknown>),
    url: `ws://127.0.0.1:${PORT}/bridge`,
    token,
  });
  channel.start();
  let rpc = 100;
  const call = (method: string, params?: unknown) => {
    const id = rpc++;
    channel.handleLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return until(() => lines.find((l) => l.id === id), `rpc ${method}`);
  };
  return { channel, lines, call };
}

async function openVoice() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/voice`, { headers: { Origin: ORIGIN }, protocols: [token] });
  ws.binaryType = "arraybuffer";
  const messages: ServerMessage[] = [];
  let audioBytes = 0;
  ws.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data !== "string") {
      audioBytes += (e.data as ArrayBuffer).byteLength;
      return;
    }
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
  const close = () =>
    new Promise<void>((res) => {
      ws.addEventListener("close", () => res());
      ws.close();
    });
  return { messages, find, send, mic, close, audio: () => audioBytes };
}

test("/bridge gates: no token → 401, any Origin (even the overlay's) → 403", async () => {
  const noToken = await fetch(`http://127.0.0.1:${PORT}/bridge`, { headers: upgradeHeaders({}) });
  expect(noToken.status).toBe(401);
  for (const origin of [ORIGIN, "https://evil.example"]) {
    const res = await fetch(`http://127.0.0.1:${PORT}/bridge`, { headers: upgradeHeaders({ Origin: origin, "Sec-WebSocket-Protocol": token }) });
    expect(res.status).toBe(403);
  }
});

test("speak with no voice session: Claude is told it was not heard", async () => {
  const { channel, call } = startChannel();
  await until(() => (channel.connected ? true : undefined), "channel connected");
  const r = (await call("tools/call", { name: "speak", arguments: { text: "Hello." } })) as { result: { isError?: boolean; content: { text: string }[] } };
  expect(r.result.isError).toBe(true);
  expect(r.result.content[0]!.text).toContain("not on");
  channel.stop();
});

test("Claude Code mode: spoken turn → channel notification (not the brain); speak → Engine voice", async () => {
  const v = await openVoice();
  v.send({ type: "voice_start", reply_lang: "auto" });
  await v.find("voice_state", (m) => m.state === "listening");

  // Target Claude Code before any channel: status says not connected.
  v.send({ type: "voice_target", target: "claude_code" });
  await v.find("bridge_status", (m) => m.target === "claude_code" && !m.connected);

  const { channel, lines, call } = startChannel();
  await v.find("bridge_status", (m) => m.connected); // the daemon told the open voice socket
  const init = (await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } })) as {
    result: { capabilities: unknown };
  };
  expect(init.result.capabilities).toEqual({ experimental: { "claude/channel": {} }, tools: {} });

  // A spoken turn goes to Claude Code as a channel event, and the overlay gets bridge_turn, not user_turn.
  v.mic(5000, 1.0);
  v.mic(0, 0.5);
  const bt = await v.find("bridge_turn");
  const note = await until(() => lines.find((l) => l.method === "notifications/claude/channel"), "channel notification");
  const params = note.params as { content: string; meta: { utterance_id: string; via: string } };
  expect(params.content).toBe(bt.text);
  expect(params.content).toMatch(/fake transcript \d+ samples/);
  expect(params.meta.via).toBe("voice");
  expect(v.messages.some((m) => m.type === "user_turn")).toBe(false);

  // Claude speaks: Engine's TTS says it on the voice socket with a cc- turn id.
  const before = v.audio();
  const r = (await call("tools/call", { name: "speak", arguments: { text: "The build is green. Merging now." } })) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  expect(r.result.isError).toBeUndefined();
  expect(r.result.content[0]!.text).toBe("spoken");
  const started = await v.find("speak_started", (m) => m.turn_id.startsWith("cc-"));
  await v.find("speak_text", (m) => m.turn_id === started.turn_id && m.text === "The build is green.");
  await v.find("speak_done", (m) => m.turn_id === started.turn_id);
  expect(v.audio()).toBeGreaterThan(before);

  // Channel goes away: the voice socket hears it, and a turn now reports the missing session.
  channel.stop();
  await until(() => (v.messages.filter((m) => m.type === "bridge_status" && !m.connected).length >= 2 ? true : undefined), "disconnected status");
  v.mic(5000, 1.0);
  v.mic(0, 0.5);
  await v.find("voice_error", (m) => m.code === "bridge_not_connected");
  await v.close();
}, 20_000);
