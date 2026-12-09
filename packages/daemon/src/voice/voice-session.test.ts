import { afterEach, describe, expect, test } from "bun:test";
import type { ServerMessage, SpokenLang } from "@agentic/voice-wire";
import { VAD_FRAME } from "./turn-taker.js";
import { VoiceHub, voiceHubOptionsFromEnv } from "./hub.js";
import { DEFAULT_VOICE_SETTINGS, MAX_MIC_FRAME_BYTES, VoiceSession, type VoiceSettings } from "./voice-session.js";
import { VoiceWorkerError, type LoadConfig, type TtsStream, type VoiceWorker, type WorkerEvent } from "./worker-host.js";

/** In-memory worker: VAD prob = first sample / 10000 per frame; Smart Turn 0.95; tts held open. */
class FakeWorker implements VoiceWorker {
  exited = false;
  pid = 1;
  loads: LoadConfig[] = [];
  vadCalls = 0;
  ttsCancelled = 0;
  private listeners = new Set<(ev: WorkerEvent) => void>();
  private leftover = 0;
  private openTts: { onChunk: (pcm: Int16Array) => void; finish: () => void }[] = [];

  async ensureLoaded(cfg: LoadConfig): Promise<void> {
    this.loads.push(cfg);
    this.emit({ ev: "loading", model: cfg.stt });
  }
  async vad(pcm: Int16Array): Promise<number[]> {
    this.vadCalls++;
    const total = this.leftover + pcm.length;
    const n = Math.floor(total / VAD_FRAME);
    this.leftover = total - n * VAD_FRAME;
    return Array.from({ length: n }, () => (pcm[0] ?? 0) / 10000);
  }
  vadResets = 0;
  async vadReset(): Promise<void> {
    this.vadResets++;
    this.leftover = 0;
  }
  async turn(): Promise<number> {
    return 0.95;
  }
  async stt(): Promise<{ text: string; lang: string }> {
    return { text: "hello", lang: "en" };
  }
  tts(_text: string, _lang: SpokenLang, onChunk: (pcm: Int16Array) => void): TtsStream {
    let finish: () => void = () => undefined;
    const done = new Promise<void>((r) => (finish = r));
    this.openTts.push({ onChunk, finish });
    return {
      done,
      cancel: () => {
        this.ttsCancelled++;
        finish();
      },
    };
  }
  /** Push a chunk of 24 kHz audio to every open tts stream. */
  chunk(samples: number): void {
    for (const t of this.openTts) t.onChunk(new Int16Array(samples));
  }
  onEvent(l: (ev: WorkerEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(ev: WorkerEvent): void {
    for (const l of this.listeners) l(ev);
  }
  async dispose(): Promise<void> {
    this.exited = true;
  }
}

const sessions: VoiceSession[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.close();
});

function setup(acquire?: () => VoiceWorker, settings: VoiceSettings = DEFAULT_VOICE_SETTINGS) {
  const worker = new FakeWorker();
  const out: ServerMessage[] = [];
  let audio = 0;
  const session = new VoiceSession({
    send: (m) => out.push(m),
    sendAudio: (b) => (audio += b.byteLength),
    acquireWorker: acquire ?? (() => worker),
    settings: () => settings,
  });
  sessions.push(session);
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await session.turnTaker?.settled();
      await Promise.resolve();
    }
  };
  const mic = (amp: number, frames: number) =>
    session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
  return { worker, out, session, flush, mic, audio: () => audio };
}

describe("VoiceSession", () => {
  test("worker unavailable → voice_error + state error, the session keeps going", async () => {
    const t = setup(() => {
      throw new VoiceWorkerError("worker_unavailable", "voice worker cannot start: install uv: brew install uv");
    });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(t.out).toContainEqual(expect.objectContaining({ type: "voice_error", code: "worker_unavailable" }));
    expect(t.out.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "worker_unavailable" });
    t.session.handleText("not json");
    t.session.handleText(JSON.stringify({ type: "nope" }));
  });

  test("audio before voice_start and oversized frames are dropped", async () => {
    const t = setup();
    t.mic(9000, 4);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    expect(t.out.map((m) => m.type === "voice_state" && m.state)).toEqual(["loading", "loading", "listening"]);
    t.session.handleBinary(new Uint8Array(MAX_MIC_FRAME_BYTES + 2));
    await t.flush();
    expect(t.worker.vadCalls).toBe(0);
  });

  test("the worker dying mid-session is reported as worker_crashed", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.worker.exited = true;
    t.worker.emit({ ev: "exited" });
    expect(t.out).toContainEqual(expect.objectContaining({ type: "voice_error", code: "worker_crashed" }));
    expect(t.out.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "worker_crashed" });
  });

  test("barge-in while speaking cancels the tts, sends barge_in, then speak_done", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn");
    expect(turn).toBeDefined();
    const id = (turn as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "One. Two. Three." }));
    await t.flush();
    t.worker.chunk(24000 * 5);
    expect(t.audio()).toBe(24000 * 5 * 2);
    expect(t.out).toContainEqual({ type: "voice_state", state: "speaking" });
    t.mic(9000, 16); // 0.51 s of speech over the Engine (the echo guard needs 0.45 s)
    await t.flush();
    expect(t.out).toContainEqual({ type: "barge_in" });
    expect(t.worker.ttsCancelled).toBe(1);
    expect(t.out.at(-1)).toEqual({ type: "speak_done", turn_id: id });
    // the reply is not spoken again for that turn
    const before = t.out.length;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Again." }));
    await t.flush();
    expect(t.out.slice(before).some((m) => m.type === "speak_started")).toBe(false);
  });
});

describe("VoiceSession — reply language", () => {
  const spokenLang = async (overlay: string, setting: VoiceSettings["replyLang"]) => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, replyLang: setting });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: overlay }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn") as { turn_id: string };
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Добре." }));
    await t.flush();
    return (t.out.find((m) => m.type === "speak_started") as { lang: string }).lang;
  };

  test("overlay 'auto' defers to the settings screen's reply language", async () => {
    // the fake STT hears English; the settings say Ukrainian → the Ukrainian voice speaks
    expect(await spokenLang("auto", "uk")).toBe("uk");
  });

  test("an explicit overlay choice wins over the setting; both auto → the user's language", async () => {
    expect(await spokenLang("ru", "uk")).toBe("ru");
    expect(await spokenLang("auto", "auto")).toBe("en");
  });
});

describe("VoiceHub — default-off flag", () => {
  test("voice is off unless AGENTIC_VOICE=1", () => {
    expect(voiceHubOptionsFromEnv({}).enabled).toBe(false);
    expect(voiceHubOptionsFromEnv({ AGENTIC_VOICE: "true" }).enabled).toBe(false);
    expect(voiceHubOptionsFromEnv({ AGENTIC_VOICE: "1" }).enabled).toBe(true);
  });

  test("a disabled hub answers voice_start with voice_disabled and never builds a worker", () => {
    let built = 0;
    const hub = new VoiceHub({ enabled: false, createWorker: () => (built++, new FakeWorker()), idleMs: 0 });
    try {
      const sent: ServerMessage[] = [];
      const ws = {
        data: {},
        send: (d: string | Uint8Array) => {
          if (typeof d === "string") sent.push(JSON.parse(d) as ServerMessage);
          return 1;
        },
      };
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      expect(built).toBe(0);
      expect(sent.some((m) => m.type === "voice_error" && m.code === "voice_disabled")).toBe(true);
      expect(sent.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "voice_disabled" });
      hub.close(ws);
    } finally {
      hub.stop();
    }
  });
});

describe("VoiceHub — one VAD stream per worker", () => {
  test("a second session replaces the first: the first ends with an error, and its close does not reset the new session's VAD", async () => {
    const worker = new FakeWorker();
    const hub = new VoiceHub({ createWorker: () => worker, idleMs: 0 });
    try {
      const sent: { a: ServerMessage[]; b: ServerMessage[] } = { a: [], b: [] };
      const sock = (k: "a" | "b") => ({
        data: {},
        send: (d: string | Uint8Array) => {
          if (typeof d === "string") sent[k].push(JSON.parse(d) as ServerMessage);
          return 1;
        },
      });
      const a = sock("a");
      const b = sock("b");
      const start = JSON.stringify({ type: "voice_start", reply_lang: "en" });
      const listening = (k: "a" | "b") =>
        sent[k].some((m) => m.type === "voice_state" && m.state === "listening");
      hub.message(a, start);
      const deadline = Date.now() + 2000;
      while (!listening("a") && Date.now() < deadline) await Promise.resolve();
      expect(listening("a")).toBe(true);

      hub.message(b, start);
      while (!listening("b") && Date.now() < deadline) await Promise.resolve();
      expect(listening("b")).toBe(true);
      expect(sent.a.some((m) => m.type === "voice_error" && m.code === "replaced")).toBe(true);
      expect(sent.a.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "replaced" });

      const resets = worker.vadResets;
      hub.close(a); // the old socket's close arrives late
      expect(worker.vadResets).toBe(resets);
      hub.close(b);
      expect(worker.vadResets).toBe(resets + 1);
    } finally {
      hub.stop();
    }
  });
});
