/**
 * Ending a voice conversation by voice, end to end (spec voice-end-conversation, gate 2): a REAL
 * daemon whose brain runs on a scripted model, a real `/voice` socket with the Python worker in
 * --fake mode, and the overlay's side played by this test (user_turn → session_start + turn_link,
 * reply → speak). The brain calls end_conversation and says goodbye; the goodbye is spoken, then
 * voice_end arrives and the daemon stops listening. Every wait is event-driven with a deadline.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../memory/token-store.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/types.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = ["AGENTIC_DATA_DIR", "LLM_PROVIDER", "EMBEDDING_PROVIDER", "AGENTIC_VOICE", "AGENTIC_VOICE_PREWARM", "AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_IDLE_MS", "AGENTIC_CLAUDE_BIN"];
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const GOODBYE = "Bye, talk soon!";

const requests: ModelRequest[] = [];
const rounds: ModelEvent[][] = [
  // A typed turn first (only checks that the tool is offered while voice is on).
  [{ type: "text", delta: "Typed answer." }, DONE("end")],
  // The spoken "ok, that's all, thanks": the brain ends the conversation and says goodbye.
  [{ type: "tool_call", call: { id: "e1", name: "end_conversation", input: {} } }, DONE("tool_use")],
  [{ type: "text", delta: GOODBYE }, DONE("end")],
  // Typed "you can close now": the same tool; the turn ends with the close reason.
  [{ type: "tool_call", call: { id: "e2", name: "end_conversation", input: {} } }, DONE("tool_use")],
  [{ type: "text", delta: "Closing. Bye!" }, DONE("end")],
];
const brainModel: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream(req) {
    requests.push(structuredClone(req));
    for (const e of rounds[Math.min(requests.length - 1, rounds.length - 1)]!) yield e;
  },
};

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
let dataDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  dataDir = mkdtempSync(join(tmpdir(), "end-convo-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "llm";
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  process.env.AGENTIC_CLAUDE_BIN = join(dataDir, "no-claude-here"); // only end_conversation matters
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel });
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

test("'ok, that's all, thanks' by voice: the brain calls end_conversation, the goodbye is spoken, then voice_end and the daemon stops listening", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!).filter((m) => m !== undefined);
  const find = <T extends ServerMessage["type"]>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true) =>
    until(() => messages().find((m) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>)) as Extract<ServerMessage, { type: T }> | undefined, type);
  const mic = (amplitude: number, secs: number) => {
    for (let i = 0; i < Math.round(secs * 10); i++) voice.ws.send(new Int16Array(1600).fill(amplitude));
  };

  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await find("voice_state", (m) => m.state === "listening");
  const session = await open("/");

  // While voice is on, the brain is offered end_conversation (a typed turn's call would do
  // nothing, since no spoken turn waits for its reply: unit-tested in voice-session.test.ts).
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hello", client_session_id: "typed" }));
  await until(() => (session.frames.some((f) => f.includes("Typed answer.")) ? true : undefined), "typed reply");
  expect(requests[0]!.tools?.map((t) => t.name)).toContain("end_conversation");

  // The spoken turn, played as the overlay does it.
  mic(5000, 1.0);
  mic(0, 0.5);
  const turn = await find("user_turn");
  // The scripted model answers at once, so the link goes first (a real model takes far longer
  // than the overlay's turn_link, which it sends as soon as the turn is sent).
  voice.ws.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "spoken" }));
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: "spoken" }));
  await until(() => (session.frames.some((f) => f.includes(GOODBYE)) ? true : undefined), "goodbye reply");
  voice.ws.send(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: GOODBYE }));

  const end = await find("voice_end");
  expect(end).toEqual({ type: "voice_end", reason: "user_asked" });
  const all = messages();
  const endAt = all.findIndex((m) => m.type === "voice_end");
  const spokeAt = all.findIndex((m) => m.type === "speak_text" && m.text === GOODBYE);
  const doneAt = all.findIndex((m) => m.type === "speak_done" && m.turn_id === turn.turn_id);
  expect(spokeAt).toBeGreaterThanOrEqual(0); // the goodbye was said
  expect(doneAt).toBeGreaterThan(spokeAt);
  expect(endAt).toBeGreaterThan(doneAt); // and only then the end

  // The daemon stopped listening: more speech makes no new turn.
  const turnsBefore = all.filter((m) => m.type === "user_turn").length;
  mic(5000, 1.0);
  mic(0, 0.5);
  voice.ws.send(JSON.stringify({ type: "voice_stop" })); // the overlay's stop after playback
  await find("voice_state", (m) => m.state === "idle");
  expect(messages().filter((m) => m.type === "user_turn").length).toBe(turnsBefore);

  // The spoken turn ended through voice_end: its session_end stays "completed".
  const ends = (): Array<{ type: string; reason?: string }> =>
    session.frames.map((f) => JSON.parse(f) as { type: string; reason?: string }).filter((m) => m.type === "session_end");
  expect(ends().map((m) => m.reason)).toEqual(["completed", "completed"]);

  // Typed "you can close now" (voice is off by now): the turn ends with the close reason.
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "you can close now", client_session_id: "typed-close" }));
  await until(() => (ends().length === 3 ? true : undefined), "typed close turn end");
  expect(session.frames.some((f) => f.includes("Closing. Bye!"))).toBe(true); // the goodbye is still shown
  expect(ends()[2]!.reason).toBe("closed_by_request");

  voice.ws.close();
  session.ws.close();
});
