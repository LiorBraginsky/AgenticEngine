/**
 * Voice latency, real producer → consumer path (CLAUDE.md gate 2): a real daemon runs the brain
 * on an OpenAI-compatible model served by a fake loopback server that streams the reply and then
 * HOLDS the stream open. The voice socket links its turn to that brain session (`turn_link`) and
 * must start speaking the first sentence while the model is still writing, i.e. before the
 * overlay could have received any show_text. No test sleeps: waits are event-driven with deadlines.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../memory/token-store.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = [
  "AGENTIC_DATA_DIR",
  "LLM_PROVIDER",
  "EMBEDDING_PROVIDER",
  "MEMORY_PROVIDER",
  "AGENTIC_MODEL_BRAIN",
  "AGENTIC_PROVIDER_FAKE_BASE_URL",
  "AGENTIC_VOICE",
  "AGENTIC_VOICE_PREWARM",
  "AGENTIC_VOICE_WORKER_CMD",
  "AGENTIC_VOICE_IDLE_MS",
];

/** Fake OpenAI-compatible chat endpoint: streams the first sentence, then waits for `release`. */
let release: () => void = () => undefined;
const released = new Promise<void>((r) => (release = r));
let modelRequests = 0;
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    modelRequests++;
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(ctl) {
        ctl.enqueue(enc.encode(chunk({ role: "assistant", content: "Hello there. " })));
        ctl.enqueue(enc.encode(chunk({ content: "Second" })));
        await released; // the model is still "writing"
        ctl.enqueue(enc.encode(chunk({ content: " one." })));
        ctl.enqueue(enc.encode(chunk({}, "stop")));
        ctl.enqueue(enc.encode("data: [DONE]\n\n"));
        ctl.close();
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  },
});

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  const dataDir = mkdtempSync(join(tmpdir(), "voice-stream-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "llm";
  process.env.EMBEDDING_PROVIDER = "none";
  process.env.MEMORY_PROVIDER = "dumb-tail";
  process.env.AGENTIC_MODEL_BRAIN = "openai-compat:m@fake";
  process.env.AGENTIC_PROVIDER_FAKE_BASE_URL = `http://127.0.0.1:${model.port}/v1`;
  process.env.AGENTIC_VOICE = "1";
  process.env.AGENTIC_VOICE_PREWARM = "0";
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0";
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0);
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  release();
  await server.stop(true);
  await model.stop(true);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function open(path: string): Promise<WebSocket> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    ws.binaryType = "arraybuffer";
    const timer = setTimeout(() => rej(new Error("open timeout")), 3000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      res(ws);
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rej(new Error("ws error"));
    });
  });
}

async function until<T>(get: () => T | undefined, what: string, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

test("speech starts at the first sentence while the brain is still streaming its reply", async () => {
  const voice = await open("/voice");
  const main = await open("/");
  const vmsgs: ServerMessage[] = [];
  voice.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") {
      const m = parseServerMessage(e.data);
      if (m) vmsgs.push(m);
    }
  });
  const mainTypes: string[] = [];
  main.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") mainTypes.push((JSON.parse(e.data) as { type: string }).type);
  });
  try {
    voice.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await until(() => vmsgs.find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
    for (let i = 0; i < 10; i++) voice.send(new Int16Array(1600).fill(5000));
    for (let i = 0; i < 5; i++) voice.send(new Int16Array(1600));
    const turn = await until(
      () => vmsgs.find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"),
      "user_turn",
    );

    // What the overlay does: send the transcript to the brain, then link the voice turn to it.
    const cid = crypto.randomUUID();
    main.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: cid }));
    voice.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: cid }));

    const started = await until(
      () => vmsgs.find((m) => m.type === "speak_started" && m.turn_id === turn.turn_id),
      "speak_started before the reply is complete",
    );
    expect(started).toBeDefined();
    // The model has not finished: the overlay holds no answer yet, the brain still streams.
    expect(mainTypes).not.toContain("tool_call");
    expect(modelRequests).toBe(1);

    release();
    await until(() => (mainTypes.includes("session_end") ? true : undefined), "brain turn end");
    // The final speak (what the overlay sends after show_text) adds nothing already said.
    voice.send(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Hello there. Second one." }));
    await until(() => vmsgs.find((m) => m.type === "speak_done" && m.turn_id === turn.turn_id), "speak_done");
    expect(vmsgs.filter((m) => m.type === "speak_started")).toHaveLength(1);
  } finally {
    voice.close();
    main.close();
  }
});

test("captions on the real path: user_partial while talking, then each spoken sentence as speak_text before its audio", async () => {
  release(); // this test's model reply streams straight through
  const voice = await open("/voice");
  const main = await open("/");
  const vmsgs: ServerMessage[] = [];
  /** Text frame types and "audio", in arrival order. */
  const order: string[] = [];
  voice.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") {
      const m = parseServerMessage(e.data);
      if (m) {
        vmsgs.push(m);
        order.push(m.type);
      }
    } else {
      order.push("audio");
    }
  });
  const mainTypes: string[] = [];
  main.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") mainTypes.push((JSON.parse(e.data) as { type: string }).type);
  });
  try {
    voice.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await until(() => vmsgs.find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
    // 1.6 s of speech: the daemon (interim on by default) captions it before the turn ends.
    for (let i = 0; i < 16; i++) voice.send(new Int16Array(1600).fill(5000));
    await until(() => vmsgs.find((m) => m.type === "user_partial"), "user_partial while talking");
    for (let i = 0; i < 5; i++) voice.send(new Int16Array(1600));
    const turn = await until(
      () => vmsgs.find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"),
      "user_turn",
    );
    expect(order.indexOf("user_partial")).toBeLessThan(order.indexOf("user_turn"));

    const cid = crypto.randomUUID();
    main.send(JSON.stringify({ type: "session_start", trigger: "user", text: turn.text, client_session_id: cid }));
    voice.send(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: cid }));
    await until(() => (mainTypes.includes("session_end") ? true : undefined), "brain turn end");
    voice.send(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Hello there. Second one." }));
    await until(() => vmsgs.find((m) => m.type === "speak_done" && m.turn_id === turn.turn_id), "speak_done");

    const texts = vmsgs.filter((m) => m.type === "speak_text").map((m) => (m as { text: string }).text);
    expect(texts).toEqual(["Hello there.", "Second one."]);
    // Each caption comes before that sentence's audio: the overlay can time it to playback.
    const reply = order.slice(order.indexOf("speak_started"));
    const first = reply.indexOf("speak_text");
    const second = reply.lastIndexOf("speak_text");
    expect(reply.slice(first + 1, second)).toContain("audio");
    expect(reply.slice(second + 1)).toContain("audio");
  } finally {
    voice.close();
    main.close();
  }
});

test("the real path: the user goes on right after a turn, so its brain ends cancelled and shows nothing", async () => {
  release(); // the model answers straight through
  const voice = await open("/voice");
  const main = await open("/");
  const vmsgs: ServerMessage[] = [];
  voice.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") {
      const m = parseServerMessage(e.data);
      if (m) vmsgs.push(m);
    }
  });
  const mainMsgs: { type: string; reason?: string }[] = [];
  main.addEventListener("message", (e: MessageEvent) => {
    if (typeof e.data === "string") mainMsgs.push(JSON.parse(e.data) as { type: string; reason?: string });
  });
  try {
    voice.send(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await until(() => vmsgs.find((m) => m.type === "voice_state" && m.state === "listening"), "listening");
    for (let i = 0; i < 10; i++) voice.send(new Int16Array(1600).fill(5000));
    for (let i = 0; i < 5; i++) voice.send(new Int16Array(1600));
    const half = await until(
      () => vmsgs.find((m): m is Extract<ServerMessage, { type: "user_turn" }> => m.type === "user_turn"),
      "user_turn",
    );
    const cid = crypto.randomUUID();
    main.send(JSON.stringify({ type: "session_start", trigger: "user", text: half.text, client_session_id: cid }));
    voice.send(JSON.stringify({ type: "turn_link", turn_id: half.turn_id, client_session_id: cid }));
    // …a pause, and the user goes on with the same phrase
    for (let i = 0; i < 10; i++) voice.send(new Int16Array(1600).fill(5000));
    for (let i = 0; i < 5; i++) voice.send(new Int16Array(1600));
    await until(() => vmsgs.find((m) => m.type === "turn_retracted" && m.turn_id === half.turn_id), "turn_retracted");
    const end = await until(() => mainMsgs.find((m) => m.type === "session_end"), "the half's brain turn ends");
    expect(end.reason).toBe("cancelled");
    expect(mainMsgs.some((m) => m.type === "tool_call")).toBe(false); // no show_text for the half
    await until(() => (vmsgs.filter((m) => m.type === "user_turn").length === 2 ? true : undefined), "the merged turn");
  } finally {
    voice.close();
    main.close();
  }
});
