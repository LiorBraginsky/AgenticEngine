import { afterEach, beforeAll, beforeEach, jest } from "bun:test";
import type { ServerMessage } from "@agentic/voice-wire";
import type { ModelClient, ModelRequest } from "../models/index.js";
import type { Heard } from "./listening.js";
import type { VoiceSessionDeps } from "./session-deps.js";
import { loadLangStats } from "./text.js";
import { VAD_FRAME } from "./turn-taker.js";
import { DEFAULT_VOICE_SETTINGS, VoiceSession } from "./voice-session.js";
import type { VoiceWorker } from "./worker-host.js";

export const ME = 9_000;
export const TV = -9_000;
export const RATE = 16_000;
export const FRAME_MS = (VAD_FRAME * 1_000) / RATE;

const speakers = (pcm: Int16Array): string => {
  const said: string[] = [];
  for (let i = 0; i < pcm.length; i += VAD_FRAME) {
    const who = pcm[i]! > 0 ? "me" : pcm[i]! < 0 ? "tv" : undefined;
    if (who && who !== said.at(-1)) said.push(who);
  }
  return said.join(" ");
};

export class RoomWorker implements VoiceWorker {
  exited = false;
  pid = 1;
  sendsAudioAway = false;
  prints: (pcm: Int16Array) => Promise<Float32Array[]> = (pcm) => Promise.resolve(RoomWorker.printsOf(pcm));
  hear: (pcm: Int16Array) => Promise<Heard> = (pcm) => Promise.resolve({ text: speakers(pcm), lang: "en" });
  asked: number[] = [];
  private rest = new Int16Array(0);
  private speaking: { onChunk: (pcm: Int16Array) => void; finish: () => void }[] = [];

  static printsOf(pcm: Int16Array): Float32Array[] {
    return [new Float32Array(pcm.reduce((a, b) => a + b, 0) >= 0 ? [1, 0] : [0, 1])];
  }

  ensureLoaded = () => Promise.resolve();
  vad(pcm: Int16Array): Promise<number[]> {
    const all = new Int16Array([...this.rest, ...pcm]);
    const probs: number[] = [];
    let i = 0;
    for (; i + VAD_FRAME <= all.length; i += VAD_FRAME) probs.push(Math.abs(all[i]!) / 10_000);
    this.rest = all.slice(i);
    return Promise.resolve(probs);
  }
  vadReset = () => Promise.resolve();
  turn = () => Promise.resolve(0.95);
  voices(pcm: Int16Array): Promise<Float32Array[]> {
    this.asked.push(pcm.length / RATE);
    return this.prints(pcm);
  }
  stt = (pcm: Int16Array) => this.hear(pcm);
  tts(_text: string, _lang: string, onChunk: (pcm: Int16Array) => void) {
    let finish: () => void = () => undefined;
    const done = new Promise<void>((r) => (finish = r));
    this.speaking.push({ onChunk, finish });
    return { done, cancel: () => finish() };
  }
  speaks(seconds: number): void {
    for (const s of this.speaking) s.onChunk(new Int16Array(24_000 * seconds));
  }
  finish(): void {
    for (const s of this.speaking.splice(0)) s.finish();
  }
  onEvent = () => () => undefined;
  dispose = () => Promise.resolve();
}

export const asked = (req: ModelRequest): { heard: string; engine_said?: string } => {
  const first = req.messages[0]!;
  return JSON.parse(first.role === "user" && typeof first.content === "string" ? first.content : "{}") as { heard: string };
};

type Answer = "engine" | "others" | "unsure" | "error" | "never";

const sessions: VoiceSession[] = [];

export function useRooms(): void {
  beforeAll(loadLangStats);
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    for (const s of sessions.splice(0)) s.close();
    jest.useRealTimers();
  });
}

export async function room(extra: Partial<Pick<VoiceSessionDeps, "bridge" | "card" | "trace" | "replies" | "settings" | "languageWindow">> = {}, withBrain = true, prepare: (worker: RoomWorker) => void = () => undefined) {
  const worker = new RoomWorker();
  prepare(worker);
  const out: ServerMessage[] = [];
  const requests: ModelRequest[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const waiting: ((a: Answer) => void)[] = [];
  let answers: (words: string) => Answer = (words) => (words.includes("tv") ? "others" : "engine");
  const brain: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: false, streaming: true, promptCaching: false },
    async *stream(req, signal) {
      requests.push(req);
      signals.push(signal);
      let answer = answers(asked(req).heard);
      if (answer === "never") answer = await new Promise<Answer>((r) => waiting.push(r));
      if (answer === "error") yield { type: "error", kind: "unavailable", detail: "down" };
      else {
        yield { type: "text", delta: answer };
        yield { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      }
    },
  };
  const session = new VoiceSession({
    send: (m) => out.push(m),
    sendAudio: () => undefined,
    acquireWorker: () => worker,
    settings: () => DEFAULT_VOICE_SETTINGS,
    now: () => Date.now(),
    ...(withBrain ? { brain: () => brain } : {}),
    ...extra,
  });
  sessions.push(session);
  const send = (msg: object) => session.handleText(JSON.stringify(msg));
  const flush = async () => {
    for (let i = 0; i < 12; i++) {
      await session.turnTaker?.settled();
      await Promise.resolve();
    }
  };
  const mic = async (amp: number, seconds: number) => {
    for (let left = Math.round((seconds * RATE) / VAD_FRAME); left > 0; left--) {
      session.handleBinary(new Uint8Array(new Int16Array(VAD_FRAME).fill(amp).buffer));
      await flush();
      jest.advanceTimersByTime(FRAME_MS);
      await flush();
    }
  };
  const says = async (who: number, seconds = 1.5) => {
    await mic(who, seconds);
    await mic(0, 0.4);
  };
  const turns = () => out.filter((m) => m.type === "user_turn");
  const skipped = () => out.filter((m) => m.type === "turn_skipped");
  const reply = async (turnId = turns().at(-1)!.turn_id) => {
    send({ type: "speak", turn_id: turnId, text: "Fine." });
    await flush();
    worker.finish();
    await flush();
  };
  const slowly = (who: string) => {
    const words = Promise.withResolvers<undefined>();
    const hear = worker.hear;
    worker.sendsAudioAway = true;
    worker.hear = (pcm) => (speakers(pcm) === who ? words.promise.then(() => hear(pcm)) : hear(pcm));
    session.turnTaker!.settled = () => session.turnTaker!.vadSettled();
    return () => words.resolve(undefined);
  };
  const wait = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    await flush();
  };
  send({ type: "voice_start", reply_lang: "en" });
  await flush();
  return {
    worker, out, requests, signals, waiting, session, send, flush, mic, says, turns, skipped, reply, wait, slowly,
    verdict: (f: (words: string) => Answer) => (answers = f),
    state: () => out.findLast((m) => m.type === "voice_state")?.state,
    texts: () => turns().map((t) => t.text),
  };
}
export type Room = Awaited<ReturnType<typeof room>>;

export async function knowsMe(t: Room): Promise<Room> {
  for (let i = 0; i < 2; i++) {
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
  }
  t.out.length = 0;
  t.requests.length = 0;
  t.signals.length = 0;
  return t;
}

const windowsIn = (samples: number): number => (samples < RATE ? 0 : 1 + Math.ceil(Math.max(0, samples / RATE - 1.5) / 0.75));

export function takesTime(t: Room, ms: { words: number; print: number }): void {
  const { hear, prints } = t.worker;
  let free = 0;
  t.worker.hear = (pcm) => new Promise((resolve) => setTimeout(() => resolve(hear(pcm)), ms.words));
  t.worker.prints = (pcm) => {
    free = Math.max(free, Date.now()) + ms.print * windowsIn(pcm.length);
    return new Promise((resolve) => setTimeout(() => resolve(prints(pcm)), free - Date.now()));
  };
  t.session.turnTaker!.settled = () => t.session.turnTaker!.vadSettled();
}
