/**
 * Claude Code as a tool of Engine's brain, end to end (spec engine-claude-code-tool, gate 2):
 * a REAL daemon whose brain runs on a scripted model, a typed turn on the session socket, a real
 * `/voice` socket in normal (Engine) mode with the Python worker in --fake mode, and the fake
 * `claude` binary. The brain hands the task over; Claude Code's permission question is asked
 * aloud and answered by voice without reaching the brain; the report is said in Engine's words.
 * Every wait is event-driven with a deadline; no fixed sleeps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../memory/token-store.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../models/types.js";
import { ANSWER_MARGIN_MS } from "./approvals.js";
import { fakeClaudeBinary } from "./fixtures/fake-claude-bin.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = ["AGENTIC_DATA_DIR", "LLM_PROVIDER", "EMBEDDING_PROVIDER", "AGENTIC_VOICE", "AGENTIC_VOICE_PREWARM", "AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_IDLE_MS", "AGENTIC_CLAUDE_BIN"];
const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const SUMMARY = "Claude Code could not push, because you did not say yes.";

const requests: ModelRequest[] = [];
const rounds: ModelEvent[][] = [
  // The brain hands the task over...
  [{ type: "tool_call", call: { id: "t1", name: "claude_code", input: { task: "push my branch" } } }, DONE("tool_use")],
  [{ type: "text", delta: "I handed it to Claude Code." }, DONE("end")],
  // ...and later turns Claude Code's report into Engine's words.
  [{ type: "text", delta: SUMMARY }, DONE("end")],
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
  dataDir = mkdtempSync(join(tmpdir(), "engine-cc-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "llm";
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  process.env.AGENTIC_CLAUDE_BIN = fakeClaudeBinary(dataDir);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel, externalAgents: true }); // off by default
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

test("Engine's brain hands a task to Claude Code; its question is answered by voice in Engine mode; the report is said in Engine's words", async () => {
  const voice = await open("/voice");
  const messages = (): ServerMessage[] => voice.frames.map((f) => parseServerMessage(f)!);
  const find = <T extends ServerMessage["type"]>(type: T, pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true) =>
    until(() => messages().find((m) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>)) as Extract<ServerMessage, { type: T }> | undefined, type);
  const mic = (amplitude: number, secs: number) => {
    for (let i = 0; i < Math.round(secs * 10); i++) voice.ws.send(new Int16Array(1600).fill(amplitude));
  };
  const speak = () => {
    mic(5000, 1.0);
    mic(0, 0.5);
  };
  const saidText = (pred: (t: string) => boolean) => find("speak_text", (m) => pred(m.text));
  const heard = async (pred: (t: string) => boolean) => {
    const st = await saidText(pred);
    await find("speak_done", (m) => m.turn_id === st.turn_id);
    const from = messages().findIndex((m) => m.type === "speak_done" && m.turn_id === st.turn_id);
    await until(() => (messages().slice(from).some((m) => m.type === "voice_state" && m.state === "listening") ? true : undefined), "listening after speech");
    const t0 = Date.now();
    await until(() => (Date.now() >= t0 + ANSWER_MARGIN_MS + 50 ? true : undefined), "answer margin");
  };

  voice.ws.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await find("voice_state", (m) => m.state === "listening");

  // A typed turn: the brain calls claude_code and answers at once.
  const session = await open("/");
  session.ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "ask Claude to push my branch", client_session_id: "c1" }));
  await until(() => (session.frames.some((f) => f.includes("I handed it to Claude Code.")) ? true : undefined), "brain reply");
  expect(requests[0]!.tools?.map((t) => t.name)).toContain("claude_code");

  // Claude Code (fake) needs permission for `git push`: Engine asks aloud, in Engine mode.
  await saidText((t) => t === "Claude Code wants to run the command git space push.");
  await heard((t) => t === "Say yes or no.");
  speak(); // "fake transcript…": not a clear yes
  await heard((t) => t.startsWith("Sorry, please say yes or no"));
  speak(); // still unclear: denied

  // The report is said in Engine's words (the summary call), not Claude Code's raw text.
  await saidText((t) => t === SUMMARY);
  const summaryReq = requests[2]!;
  expect(summaryReq.system).toContain("in English");
  const input = summaryReq.messages[0]!;
  expect(input.role === "user" ? input.content : "").toContain("Not pushed.");
  // The spoken answers never reached the brain as turns.
  expect(messages().some((m) => m.type === "user_turn")).toBe(false);
  expect(requests).toHaveLength(3);

  for (const ws of [voice.ws, session.ws]) {
    await new Promise<void>((res) => {
      ws.addEventListener("close", () => res());
      ws.close();
    });
  }
}, 40_000);
