/**
 * `/voice` end to end over a real daemon socket, with the real Python worker in --fake mode
 * (stdlib only, deterministic: VAD 0.9 for loud frames, Smart Turn 0.95, STT "fake transcript N
 * samples", TTS 0.2 s of silence per 10 characters). No test sleeps: every wait is event-driven
 * with a deadline.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import { TokenStore } from "../memory/token-store.js";
import { liveVoiceHubs } from "./hub.js";

const ORIGIN = "tauri://localhost";
const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const ENV_KEYS = ["AGENTIC_DATA_DIR", "LLM_PROVIDER", "EMBEDDING_PROVIDER", "AGENTIC_VOICE", "AGENTIC_VOICE_PREWARM", "AGENTIC_VOICE_WORKER_CMD", "AGENTIC_VOICE_IDLE_MS"];

let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let PORT: number;
let token: string;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  const dataDir = mkdtempSync(join(tmpdir(), "voice-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  process.env.AGENTIC_VOICE = "1"; // voice is off by default
  process.env.AGENTIC_VOICE_PREWARM = "0"; // these tests count worker spawns themselves
  process.env.AGENTIC_VOICE_WORKER_CMD = JSON.stringify(["python3", FAKE_WORKER, "--fake"]);
  process.env.AGENTIC_VOICE_IDLE_MS = "0"; // kill the worker as soon as the last voice socket closes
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

/** A voice socket that records everything and lets a test await the next matching message. */
class VoiceClient {
  readonly ws: WebSocket;
  readonly messages: ServerMessage[] = [];
  audioBytes = 0;
  audioFrames = 0;
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void; from: number }[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (e: MessageEvent) => {
      if (typeof e.data !== "string") {
        this.audioBytes += (e.data as ArrayBuffer).byteLength;
        this.audioFrames++;
        return;
      }
      const m = parseServerMessage(e.data);
      if (!m) throw new Error("daemon sent a frame outside the voice-wire contract");
      this.messages.push(m);
      const idx = this.messages.length - 1;
      for (const w of [...this.waiters]) {
        if (idx >= w.from && w.pred(m)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
  }

  static open(): Promise<VoiceClient> {
    return new Promise((res, rej) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/voice`, { headers: { Origin: ORIGIN }, protocols: [token] });
      const c = new VoiceClient(ws);
      const timer = setTimeout(() => rej(new Error("open timeout")), 3000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        res(c);
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        rej(new Error("ws error"));
      });
    });
  }

  send(obj: unknown): void {
    this.ws.send(JSON.stringify(obj));
  }

  /** Next message (at or after index `from`) matching `pred`, within a deadline. */
  next<T extends ServerMessage["type"]>(
    type: T,
    pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true,
    from = 0,
    timeoutMs = 5000,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const match = (m: ServerMessage) => m.type === type && pred(m as Extract<ServerMessage, { type: T }>);
    const found = this.messages.slice(from).find(match);
    if (found) return Promise.resolve(found as Extract<ServerMessage, { type: T }>);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        rej(new Error(`timed out waiting for ${type}; got ${JSON.stringify(this.messages.map((m) => m.type))}`));
      }, timeoutMs);
      const waiter = {
        pred: match,
        from,
        resolve: (m: ServerMessage) => {
          clearTimeout(timer);
          res(m as Extract<ServerMessage, { type: T }>);
        },
      };
      this.waiters.push(waiter);
    });
  }

  /** Mic audio: `secs` of PCM16 at 16 kHz with constant amplitude, in 100 ms frames. */
  mic(amplitude: number, secs: number): void {
    const frames = Math.round(secs * 10);
    for (let i = 0; i < frames; i++) this.ws.send(new Int16Array(1600).fill(amplitude));
  }

  close(): Promise<void> {
    return new Promise((res) => {
      this.ws.addEventListener("close", () => res());
      this.ws.close();
    });
  }
}

function upgradeHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    Upgrade: "websocket",
    Connection: "Upgrade",
    // A fresh random nonce (RFC 6455 §4.1), built at runtime so no key-like literal is committed.
    "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
    "Sec-WebSocket-Version": "13",
    ...extra,
  };
}

async function pollUntil(cond: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise<void>((r) => setImmediate(r));
  }
}

const transcriptSamples = (text: string) => Number(/fake transcript (\d+) samples/.exec(text)?.[1] ?? NaN);

describe("/voice gates", () => {
  test("missing token → 401", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/voice`, { headers: upgradeHeaders({ Origin: ORIGIN }) });
    expect(res.status).toBe(401);
  });

  test("foreign Origin → 403", async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/voice`, {
      headers: upgradeHeaders({ Origin: "https://evil.example", "Sec-WebSocket-Protocol": token }),
    });
    expect(res.status).toBe(403);
  });
});

describe("/voice session over a real socket with the --fake worker", () => {
  test("start → listening, mic → user_turn, speak → audio, mute drops audio, close leaves nothing behind", async () => {
    const c = await VoiceClient.open();

    // A frozen-protocol frame on the voice socket is ignored: it never reaches the brain handler.
    c.send({ type: "session_start", trigger: "user", text: "hi", client_session_id: crypto.randomUUID() });

    c.send({ type: "voice_start", reply_lang: "auto" });
    const loading = await c.next("voice_state", (m) => m.state === "loading");
    expect(loading.detail).toBe("parakeet-tdt-0.6b-v3-uk");
    await c.next("voice_state", (m) => m.state === "listening");

    // Loud speech then silence → Smart Turn (0.95 in fake mode) ends the turn at the pause.
    c.mic(5000, 1.0);
    c.mic(0, 0.5);
    const turn = await c.next("user_turn");
    expect(turn.lang).toBe("en");
    expect(transcriptSamples(turn.text)).toBeGreaterThanOrEqual(16000);
    expect(c.messages.some((m) => m.type === "voice_state" && m.state === "hearing")).toBe(true);

    // speak → speak_started, binary 24 kHz audio, speak_done, then back to listening after playback.
    const mark = c.messages.length;
    c.send({ type: "speak", turn_id: turn.turn_id, text: "Hello **there**. See [the docs](https://example.com/x)." });
    const started = await c.next("speak_started", (m) => m.turn_id === turn.turn_id, mark);
    expect(started.lang).toBe("en");
    await c.next("voice_state", (m) => m.state === "speaking", mark);
    await c.next("speak_done", (m) => m.turn_id === turn.turn_id, mark);
    expect(c.audioFrames).toBeGreaterThan(0);
    expect(c.audioBytes % 2).toBe(0);
    await c.next("voice_state", (m) => m.state === "listening", mark);

    // speak for an unknown turn is ignored (no speak_started).
    c.send({ type: "speak", turn_id: "not-a-turn", text: "Nope." });

    // Mute: frames are dropped. Speak while muted, unmute, speak a shorter turn: the first turn
    // after unmute holds only the unmuted audio.
    const muteMark = c.messages.length;
    c.send({ type: "mute", muted: true });
    await c.next("voice_state", (m) => m.state === "idle" && m.detail === "muted", muteMark);
    c.mic(5000, 2.0);
    c.mic(0, 0.5);
    c.send({ type: "mute", muted: false });
    await c.next("voice_state", (m) => m.state === "listening", muteMark);
    c.mic(5000, 0.5);
    c.mic(0, 0.5);
    const second = await c.next("user_turn", () => true, muteMark);
    expect(transcriptSamples(second.text)).toBeLessThan(1.5 * 16000);
    expect(c.messages.filter((m) => m.type === "user_turn")).toHaveLength(2);
    expect(c.messages.some((m) => m.type === "speak_started" && m.turn_id === "not-a-turn")).toBe(false);
    expect(c.messages.some((m) => m.type === "voice_error")).toBe(false);

    // Close: the session goes, and (idle 0 ms) the worker process is killed; no idle timer remains.
    const hub = [...liveVoiceHubs].find((h) => h.stats().workerPid !== undefined);
    expect(hub).toBeDefined();
    const pid = hub!.stats().workerPid!;
    await c.close();
    await pollUntil(() => hub!.stats().sessions === 0 && hub!.stats().workerPid === undefined, "voice session and worker released");
    expect(hub!.stats().idleTimer).toBe(false);
    await pollUntil(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, "worker process exited");
  }, 20000);

  test("a second voice_start after close spawns a fresh worker", async () => {
    // Live test 2026-12-12: the log said nothing about voice sessions. One line per start and end.
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    try {
      await startStopOnce();
    } finally {
      spy.mockRestore();
    }
    const voice = lines.filter((l) => l.startsWith("[voice] session"));
    expect(voice).toEqual(["[voice] session started (stt parakeet-tdt-0.6b-v3-uk)", "[voice] session ended (stopped by the app)"]);
  }, 20000);

  async function startStopOnce(): Promise<void> {
    const c = await VoiceClient.open();
    c.send({ type: "voice_start", reply_lang: "uk" });
    await c.next("voice_state", (m) => m.state === "listening");
    c.mic(5000, 0.6);
    c.mic(0, 0.5);
    const turn = await c.next("user_turn");
    const mark = c.messages.length;
    c.send({ type: "speak", turn_id: turn.turn_id, text: "Привіт." });
    const started = await c.next("speak_started", () => true, mark);
    expect(started.lang).toBe("uk"); // reply_lang wins over the turn's language
    await c.next("speak_done", () => true, mark);
    c.send({ type: "voice_stop" });
    await c.next("voice_state", (m) => m.state === "idle", mark);
    await c.close();
  }
});
