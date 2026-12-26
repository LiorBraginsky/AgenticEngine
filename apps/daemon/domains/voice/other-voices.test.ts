import { afterEach, beforeAll, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { TraceEntry } from "@agentic/kernel";
import type { ServerMessage } from "@agentic/voice-wire";
import type { ModelClient, ModelRequest } from "../models/index.js";
import type { BridgeLink, VoiceSessionDeps } from "./session-deps.js";
import { loadLangStats } from "./text.js";
import { VAD_FRAME } from "./turn-taker.js";
import { DEFAULT_VOICE_SETTINGS, VoiceSession } from "./voice-session.js";
import type { VoiceWorker } from "./worker-host.js";
import { VOICE_WAIT_MS } from "./whose-turn.js";

const ME = 9_000;
const TV = -9_000;
const RATE = 16_000;
const FRAME_MS = (VAD_FRAME * 1_000) / RATE;
const ASK_MS = 3_000;

const speakers = (pcm: Int16Array): string => {
  const said: string[] = [];
  for (let i = 0; i < pcm.length; i += VAD_FRAME) {
    const who = pcm[i]! > 0 ? "me" : pcm[i]! < 0 ? "tv" : undefined;
    if (who && who !== said.at(-1)) said.push(who);
  }
  return said.join(" ");
};

class RoomWorker implements VoiceWorker {
  exited = false;
  pid = 1;
  sendsAudioAway = false;
  prints: (pcm: Int16Array) => Promise<Float32Array[]> = (pcm) => Promise.resolve(RoomWorker.printsOf(pcm));
  hear: (pcm: Int16Array) => Promise<{ text: string; lang: string }> = (pcm) => Promise.resolve({ text: speakers(pcm), lang: "en" });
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

const asked = (req: ModelRequest): { heard: string; engine_said?: string } => {
  const first = req.messages[0]!;
  return JSON.parse(first.role === "user" && typeof first.content === "string" ? first.content : "{}") as { heard: string };
};

type Answer = "engine" | "others" | "unsure" | "error" | "never";

const sessions: VoiceSession[] = [];
beforeAll(loadLangStats);
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  for (const s of sessions.splice(0)) s.close();
  jest.useRealTimers();
});

async function room(extra: Pick<VoiceSessionDeps, "bridge" | "card" | "trace"> = {}, withBrain = true, prepare: (worker: RoomWorker) => void = () => undefined) {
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
type Room = Awaited<ReturnType<typeof room>>;

async function knowsMe(t: Room): Promise<Room> {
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

const consent = (over: Partial<BridgeLink> = {}) => {
  const consumed: string[] = [];
  const forwarded: string[] = [];
  const bridge: BridgeLink = {
    connected: true,
    consumeAnswer: (text) => (consumed.push(text), false),
    forward: (text) => (forwarded.push(text), true),
    ...over,
  };
  return { bridge, consumed, forwarded };
};

const isListening = (m: ServerMessage) => m.type === "voice_state" && m.state === "listening";

describe("another voice in the room", () => {
  test("a phrase in another voice that is not for Engine is shown as skipped, before Engine listens again, and goes nowhere else", async () => {
    const { bridge, consumed } = consent();
    const t = await knowsMe(await room({ bridge }));
    consumed.length = 0;
    await t.says(TV);
    expect(t.turns()).toEqual([]);
    expect(consumed).toEqual([]);
    expect(t.skipped()).toEqual([{ type: "turn_skipped", turn_id: expect.any(String), text: "tv" }]);
    const at = t.out.findIndex((m) => m.type === "turn_skipped");
    expect(t.out.slice(0, at).some(isListening)).toBe(false);
    expect(t.out.at(-1)).toEqual({ type: "voice_state", state: "listening" });
    expect(t.session.gate.startedAt(t.skipped()[0]!.turn_id)).toBeUndefined();
  });

  test("the question carries the words and what Engine said before; without a sample nobody is skipped", async () => {
    const t = await room();
    await t.says(TV);
    expect(t.texts()).toEqual(["tv"]);
    const known = await knowsMe(await room());
    await known.says(TV);
    expect(asked(known.requests[0]!)).toEqual({ engine_said: "Fine.", heard: "tv" });
  });

  for (const answer of ["engine", "unsure", "error"] as const) {
    test(`in another voice, when the model says ${answer}, Engine answers`, async () => {
      const t = await knowsMe(await room());
      t.verdict(() => answer);
      await t.says(TV);
      expect(t.texts()).toEqual(["tv"]);
      expect(t.skipped()).toEqual([]);
      expect(t.state()).toBe("thinking");
      await t.reply();
      expect(t.out.some((m) => m.type === "speak_text")).toBe(true);
      expect(t.state()).toBe("listening");
    });
  }

  test("a model that does not answer in three seconds: Engine answers", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    expect(t.state()).toBe("thinking");
    await t.wait(ASK_MS - 500);
    expect(t.turns()).toEqual([]);
    await t.wait(500);
    expect(t.texts()).toEqual(["tv"]);
  });

  test("under one second a voice says too little: it is answered without a question", async () => {
    const t = await knowsMe(await room());
    await t.says(TV, 0.8);
    expect(t.texts()).toEqual(["tv"]);
    expect(t.requests).toEqual([]);
  });

  test("a cloud service hears the words: the voice is still compared here", async () => {
    const t = await room();
    t.worker.sendsAudioAway = true;
    await knowsMe(t);
    await t.says(TV);
    expect(t.turns()).toEqual([]);
    expect(t.skipped()).toHaveLength(1);
  });

  test("without the voice model Engine answers everyone and asks nothing", async () => {
    const t = await room({}, true, (w) => (w.prints = () => Promise.resolve([])));
    await knowsMe(t);
    await t.says(TV);
    expect(t.texts()).toEqual(["tv"]);
    expect(t.requests).toEqual([]);
    expect(t.skipped()).toEqual([]);
  });

  test("without a brain model Engine answers everyone", async () => {
    const t = await knowsMe(await room({}, false));
    await t.says(TV);
    expect(t.texts()).toEqual(["tv"]);
  });

  test("a skipped phrase longer than the wire allows is cut to 4000 characters", async () => {
    const t = await knowsMe(await room());
    t.worker.hear = () => Promise.resolve({ text: `begins ${"tv ".repeat(3_000)}`, lang: "en" });
    await t.says(TV);
    expect(t.skipped()[0]!.text).toHaveLength(4_000);
    expect(t.skipped()[0]!.text).toStartWith("begins");
  });

  test("a phrase in another voice without words leaves nothing behind", async () => {
    const t = await knowsMe(await room());
    t.worker.hear = () => Promise.resolve({ text: "", lang: "" });
    await t.says(TV);
    expect([t.turns(), t.skipped(), t.requests, t.state()]).toEqual([[], [], [], "listening"]);
  });
});

describe("the owner of the voice waits for nothing", () => {
  const silenceToTurn = async (t: Room, who = ME): Promise<number> => {
    const before = t.turns().length;
    await t.mic(who, 1.5);
    let frames = 0;
    while (t.turns().length === before && frames < 60) {
      await t.mic(0, FRAME_MS / 1_000);
      frames++;
    }
    return frames * FRAME_MS;
  };

  test("the known voice is answered as fast as with no voice model, and the model is not asked", async () => {
    const plain = await room({}, false, (w) => (w.prints = () => Promise.resolve([])));
    const known = await knowsMe(await room());
    const [before, after] = [await silenceToTurn(plain), await silenceToTurn(known)];
    expect(after).toBe(before);
    expect(known.requests).toEqual([]);
    expect(known.texts()).toEqual(["me"]);
  });

  test("before there is a sample a slow voice model delays nothing", async () => {
    const plain = await room({}, false);
    const slow = await room({}, true, (w) => (w.prints = () => new Promise(() => undefined)));
    expect(await silenceToTurn(slow)).toBe(await silenceToTurn(plain));
  });

  test("a voice still unknown when the words are ready is waited for 100 ms and then answered", async () => {
    const t = await knowsMe(await room());
    t.worker.prints = () => new Promise(() => undefined);
    await t.mic(TV, 1.5);
    while (t.state() !== "thinking") await t.mic(0, FRAME_MS / 1_000);
    expect(t.turns()).toEqual([]);
    await t.wait(VOICE_WAIT_MS - 1);
    expect(t.turns()).toEqual([]);
    await t.wait(1);
    expect(t.texts()).toEqual(["tv"]);
    expect(t.requests).toEqual([]);
  });

  test("a voice that becomes known within that time decides", async () => {
    const t = await knowsMe(await room());
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    await t.mic(TV, 1.5);
    while (t.state() !== "thinking") await t.mic(0, FRAME_MS / 1_000);
    came.resolve([new Float32Array([0, 1])]);
    await t.flush();
    expect(t.turns()).toEqual([]);
    expect(t.skipped()).toHaveLength(1);
  });

  test("the user goes on before the voice of the first half is known: the halves are one phrase, as today", async () => {
    const t = await knowsMe(await room());
    t.worker.prints = () => new Promise(() => undefined);
    await t.mic(ME, 1.5);
    while (t.state() !== "thinking") await t.mic(0, FRAME_MS / 1_000);
    await t.says(ME, 1.2);
    await t.wait(VOICE_WAIT_MS);
    const [first, whole, ...more] = t.turns();
    expect(more).toEqual([]);
    expect(t.out.filter((m) => m.type === "turn_retracted")).toEqual([{ type: "turn_retracted", turn_id: first!.turn_id }]);
    expect(whole!.turn_id).not.toBe(first!.turn_id);
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
  });

  test("the questions about the first phrases are asked after the reply has ended, and stop when the user speaks again", async () => {
    const t = await room();
    t.verdict(() => "never");
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
    await t.says(ME);
    t.send({ type: "speak", turn_id: t.turns()[1]!.turn_id, text: "Fine." });
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
    t.worker.finish();
    await t.flush();
    expect(t.requests).toHaveLength(1);
    expect(t.signals[0]!.aborted).toBe(false);
    await t.says(ME);
    expect(t.texts()).toEqual(["me", "me", "me"]);
    expect(t.signals[0]!.aborted).toBe(true);
    t.verdict((words) => (words.includes("tv") ? "others" : "engine"));
    await t.reply();
    await t.wait(5_000);
    await t.says(TV);
    expect(t.texts()).toEqual(["me", "me", "me"]);
    expect(t.skipped()).toHaveLength(1);
    expect(t.requests).toHaveLength(4);
  });

  test("no question about a phrase too short to tell a voice, and none while the user is speaking", async () => {
    const t = await room();
    await t.says(ME, 0.8);
    await t.reply();
    await t.wait(5_000);
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
    await t.says(ME);
    t.send({ type: "speak", turn_id: t.turns().at(-1)!.turn_id, text: "Fine." });
    await t.flush();
    t.worker.speaks(10);
    await t.wait(3_000);
    await t.mic(ME, 1.2);
    expect(t.out.some((m) => m.type === "barge_in")).toBe(true);
    expect(t.state()).toBe("hearing");
    expect(t.requests).toEqual([]);
    await t.mic(0, 0.4);
    await t.reply();
    await t.wait(5_000);
    expect(t.requests).toHaveLength(2);
  });

  test("words that answered Engine's yes or no are not sent to the model", async () => {
    let waiting = true;
    const { bridge } = consent({ questionWaiting: () => waiting, consumeAnswer: () => waiting });
    const t = await room({ bridge });
    for (let i = 0; i < 2; i++) {
      await t.says(ME);
      await t.wait(5_000);
    }
    expect(t.turns()).toEqual([]);
    waiting = false;
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
    await t.says(ME);
    await t.reply();
    expect(t.requests).toHaveLength(2);
  });
});

const windowsIn = (samples: number): number => (samples < RATE ? 0 : 1 + Math.ceil(Math.max(0, samples / RATE - 1.5) / 0.75));

function takesTime(t: Room, ms: { words: number; print: number }): void {
  const { hear, prints } = t.worker;
  let free = 0;
  t.worker.hear = (pcm) => new Promise((resolve) => setTimeout(() => resolve(hear(pcm)), ms.words));
  t.worker.prints = (pcm) => {
    free = Math.max(free, Date.now()) + ms.print * windowsIn(pcm.length);
    return new Promise((resolve) => setTimeout(() => resolve(prints(pcm)), free - Date.now()));
  };
  t.session.turnTaker!.settled = () => t.session.turnTaker!.vadSettled();
}

async function phraseWithPauses(t: Room, seconds: number, pauses: number): Promise<void> {
  t.worker.turn = () => Promise.resolve(0);
  for (let i = 0; i < pauses; i++) {
    await t.mic(TV, seconds / (pauses + 1));
    await t.mic(0, 0.3);
  }
  t.worker.turn = () => Promise.resolve(0.95);
  await t.mic(TV, seconds / (pauses + 1));
  await t.mic(0, 1);
}

describe("the voice of a long phrase", () => {
  for (const pauses of [0, 14]) {
    test(`half a minute of another voice with ${pauses} pauses is known when its words are, although each print takes 60 ms`, async () => {
      const t = await knowsMe(await room());
      takesTime(t, { words: 100, print: 60 });
      await phraseWithPauses(t, 28, pauses);
      expect([t.turns(), t.skipped().length]).toEqual([[], 1]);
    });
  }

  test("a sound is printed once: a pause adds one window at most, however long the phrase before it", async () => {
    const sent = async (seconds: number, pauses: number) => {
      const t = await room();
      await phraseWithPauses(t, seconds, pauses);
      return t.worker.asked.reduce((sum, s) => sum + s, 0);
    };
    const [short, long, longWithPauses] = [await sent(12, 0), await sent(24, 0), await sent(24, 11)];
    expect(short).toBeLessThanOrEqual(2 * 12 + 1.5);
    expect(long).toBeLessThanOrEqual(2 * 24 + 1.5);
    expect(longWithPauses).toBeLessThanOrEqual(2 * (24 + 11 * 0.3) + 12 * 1.5);
  });

  test("while the words are shown live and the phrase is cut into parts, every window is still whole", async () => {
    const t = await room();
    await phraseWithPauses(t, 70, 9);
    expect(t.out.some((m) => m.type === "user_partial")).toBe(true);
    expect(new Set(t.worker.asked)).toEqual(new Set([1.5]));
  });

  test("a print that fails leaves the whole phrase untold: Engine answers", async () => {
    const t = await knowsMe(await room());
    let asked = 0;
    const { prints } = t.worker;
    t.worker.prints = (pcm) => (++asked === 2 ? Promise.reject(new Error("the voice model failed")) : prints(pcm));
    await t.says(TV, 4);
    expect(t.texts()).toEqual(["tv"]);
  });
});

describe("a phrase in another voice stands aside", () => {
  test("the user speaks right after it: it is not joined to their words", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    await t.says(ME);
    expect(t.texts()).toEqual(["me"]);
    expect(t.out.some((m) => m.type === "turn_retracted")).toBe(false);
  });

  test("it begins right after the user: their words stand alone, and they may still go on", async () => {
    const t = await knowsMe(await room());
    await t.says(ME);
    await t.says(TV, 1.1);
    expect(t.texts()).toEqual(["me", "me"]);
    expect(t.skipped().map((m) => m.text)).toEqual(["tv"]);
    const ids = t.turns().map((m) => m.turn_id);
    expect(new Set(ids).size).toBe(2);
    expect(t.out.filter((m) => m.type === "turn_retracted")).toEqual([{ type: "turn_retracted", turn_id: ids[0]! }]);
    expect(t.state()).toBe("thinking");
    await t.says(ME, 1.1);
    expect(t.out.filter((m) => m.type === "turn_retracted").map((m) => m.turn_id)).toEqual(ids);
    expect(t.texts()).toEqual(["me", "me", "me"]);
    await t.reply();
    expect(t.out.some((m) => m.type === "speak_text")).toBe(true);
  });

  test("several of them right after the user: two seconds after the user's own last word their words stay as they are", async () => {
    const t = await knowsMe(await room());
    await t.says(ME);
    await t.says(TV, 1.05);
    await t.says(TV, 1.05);
    expect(t.texts()).toEqual(["me", "me", "me"]);
    await t.says(TV, 1.05);
    expect(t.texts()).toEqual(["me", "me", "me"]);
    expect(t.skipped()).toHaveLength(3);
  });

  test("half a minute of it right after the user: the parts already recognized are told apart too", async () => {
    const t = await knowsMe(await room());
    await t.says(ME);
    await t.says(TV, 34);
    expect(t.texts()).toEqual(["me", "me"]);
    expect(t.skipped().map((m) => m.text)).toEqual(["tv tv"]);
  });

  test("the user speaks somewhere inside a long phrase of another voice: it is answered", async () => {
    const t = await knowsMe(await room());
    await t.mic(TV, 31);
    await t.mic(ME, 2);
    await t.says(TV, 3);
    expect(t.turns()).toHaveLength(1);
    expect(t.requests).toEqual([]);
  });

  test("a newer phrase ends while the model thinks: the older one is skipped, whatever the model says later", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    await t.says(ME);
    expect(t.texts()).toEqual(["me"]);
    expect(t.skipped()).toHaveLength(1);
    expect(t.signals[0]!.aborted).toBe(true);
    t.waiting[0]!("engine");
    await t.wait(ASK_MS);
    expect(t.texts()).toEqual(["me"]);
  });

  test("a phrase skipped while someone speaks is shown when they finish", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    await t.mic(TV, 1.2);
    t.waiting[0]!("others");
    await t.flush();
    expect(t.skipped()).toEqual([]);
    expect(t.state()).toBe("hearing");
    await t.mic(0, 0.3);
    expect(t.skipped()).toHaveLength(1);
    await t.mic(TV, 1.2);
    t.waiting[1]!("others");
    await t.flush();
    expect(t.skipped()).toHaveLength(1);
    await t.mic(0, 0.3);
    t.waiting[2]!("others");
    await t.flush();
    expect(new Set(t.skipped().map((m) => m.turn_id)).size).toBe(3);
    expect(t.state()).toBe("listening");
  });

  test("words that come late, after a newer phrase was skipped, are not shown over it", async () => {
    const t = await knowsMe(await room());
    const late = Promise.withResolvers<{ text: string; lang: string }>();
    const hear = t.worker.hear;
    t.worker.turn = () => Promise.resolve(0);
    t.worker.sendsAudioAway = true;
    t.worker.hear = () => late.promise;
    const taker = t.session.turnTaker!;
    taker.settled = () => taker.vadSettled();
    await t.mic(TV, 1.5);
    await t.mic(0, 3);
    t.worker.hear = hear;
    await t.mic(TV, 1.2);
    await t.mic(0, 3);
    expect(t.skipped()).toHaveLength(1);
    late.resolve({ text: "tv before", lang: "en" });
    await t.flush();
    expect(t.skipped().map((m) => m.text)).toEqual(["tv"]);
    expect(t.state()).toBe("listening");
  });

  test("accepted while Engine speaks, it interrupts Engine at that moment", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    expect(t.session.announce("The build is done.")).toEqual({ spoken: true });
    await t.flush();
    t.worker.speaks(5);
    expect(t.state()).toBe("speaking");
    expect(t.out.some((m) => m.type === "barge_in")).toBe(false);
    t.waiting[0]!("engine");
    await t.flush();
    const order = t.out.map((m) => m.type).filter((m) => m === "barge_in" || m === "user_turn");
    expect(order).toEqual(["barge_in", "user_turn"]);
    expect(t.state()).toBe("thinking");
  });

  test("voice is stopped while the model thinks: the question ends, nothing more is said or shown", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    t.send({ type: "voice_stop" });
    expect(t.signals[0]!.aborted).toBe(true);
    const sent = t.out.length;
    t.waiting[0]!("engine");
    await t.wait(ASK_MS);
    expect(t.out).toHaveLength(sent);
    t.verdict((words) => (words.includes("tv") ? "others" : "engine"));
    t.send({ type: "voice_start", reply_lang: "en" });
    await t.flush();
    await t.says(TV);
    expect(t.texts()).toEqual(["tv"]);
  });
});

describe("the user's turn comes first", () => {
  const answersAloud = async (t: Room, turnId: string, seconds: number) => {
    t.send({ type: "speak", turn_id: turnId, text: "Fine." });
    await t.flush();
    t.worker.speaks(seconds);
    t.worker.finish();
    await t.flush();
  };

  test("another voice accepted while the user waits for an answer is answered after that answer was heard to its end", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(ME);
    await t.says(TV, 1.05);
    const mine = t.turns().at(-1)!.turn_id;
    t.out.length = 0;
    t.waiting[0]!("engine");
    await t.flush();
    expect([t.turns(), t.skipped()]).toEqual([[], []]);
    await answersAloud(t, mine, 2);
    expect(t.state()).toBe("speaking");
    expect(t.turns()).toEqual([]);
    await t.wait(2_100);
    expect(t.texts()).toEqual(["tv"]);
    expect(t.out.some((m) => m.type === "barge_in")).toBe(false);
    expect(t.state()).toBe("thinking");
    await t.reply();
    expect(t.out.filter((m) => m.type === "speak_done")).toHaveLength(2);
  });

  test("of several accepted ones the newest waits, the one before it is shown as skipped", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "unsure");
    await t.says(ME);
    await t.says(TV, 1.05);
    expect(t.skipped()).toEqual([]);
    await t.says(TV, 1.05);
    expect(t.skipped()).toHaveLength(1);
    expect(new Set(t.texts())).toEqual(new Set(["me"]));
    const current = t.turns().at(-1)!.turn_id;
    t.out.length = 0;
    await t.reply(current);
    expect(t.texts()).toEqual(["tv"]);
    expect(t.skipped()).toEqual([]);
  });

  test("another voice accepted while the user speaks waits for the user's turn and its answer", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    await t.mic(ME, 1.2);
    t.waiting[0]!("engine");
    await t.flush();
    expect(t.turns()).toEqual([]);
    await t.mic(0, 0.4);
    expect(t.texts()).toEqual(["me"]);
    await t.reply();
    expect(t.texts()).toEqual(["me", "tv"]);
  });

  test("a yes or no that Engine began to wait for: the phrase that stood by is skipped", async () => {
    let waiting = false;
    const { bridge, consumed } = consent({ questionWaiting: () => waiting });
    const t = await knowsMe(await room({ bridge }));
    t.verdict(() => "never");
    await t.says(TV);
    await t.mic(ME, 1.2);
    t.waiting[0]!("engine");
    await t.mic(0, 0.4);
    consumed.length = 0;
    waiting = true;
    t.session.turnTaker!.endReply(t.turns()[0]!.turn_id);
    expect([t.texts(), consumed]).toEqual([["me"], []]);
    expect(t.skipped()).toHaveLength(1);
  });

  test("Answer pressed while the user waits is not lost, not pushed out, and does not cut the user's answer", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    await t.says(ME);
    t.send({ type: "answer_skipped", turn_id: pressed });
    expect(t.texts()).toEqual(["me"]);
    await answersAloud(t, t.turns()[0]!.turn_id, 1);
    expect(t.texts()).toEqual(["me"]);
    await t.wait(1_100);
    expect(t.turns().map((m) => m.turn_id)).toEqual([t.turns()[0]!.turn_id, pressed]);
    expect(t.out.some((m) => m.type === "barge_in")).toBe(false);
  });

  test("Answer pressed while an answer has gone on for a minute, or while its last words sound, does not cut it", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    await t.says(ME);
    t.send({ type: "speak", turn_id: t.turns()[0]!.turn_id, text: "Fine." });
    await t.flush();
    t.worker.speaks(5);
    await t.wait(61_000);
    t.send({ type: "answer_skipped", turn_id: pressed });
    expect(t.texts()).toEqual(["me"]);
    t.worker.finish();
    await t.flush();
    expect(t.texts()).toEqual(["me", "tv"]);

    const tail = await knowsMe(await room());
    await tail.says(TV);
    await tail.says(ME);
    await answersAloud(tail, tail.turns()[0]!.turn_id, 2);
    tail.send({ type: "answer_skipped", turn_id: tail.skipped()[0]!.turn_id });
    expect(tail.texts()).toEqual(["me"]);
    await tail.wait(2_100);
    expect(tail.texts()).toEqual(["me", "tv"]);
    expect(tail.out.some((m) => m.type === "barge_in")).toBe(false);
  });

  test("a pressed Answer keeps its place when another voice is accepted after it", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    t.verdict(() => "never");
    await t.says(ME);
    await t.says(TV, 1.05);
    t.send({ type: "answer_skipped", turn_id: pressed });
    t.waiting[0]!("engine");
    await t.flush();
    const mine = t.turns().at(-1)!.turn_id;
    t.out.length = 0;
    await t.reply(mine);
    expect(t.turns().map((m) => m.turn_id)).toEqual([pressed]);
    await t.reply();
    expect(t.texts()).toEqual(["tv", "tv"]);
    expect(t.skipped()).toEqual([]);
  });

  test("Answer pressed while the user speaks is answered after the user", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    await t.mic(ME, 1.2);
    t.send({ type: "answer_skipped", turn_id: t.skipped()[0]!.turn_id });
    expect(t.turns()).toEqual([]);
    await t.mic(0, 0.4);
    await t.reply();
    expect(t.texts()).toEqual(["me", "tv"]);
  });

  test("the user's words arrive while the model thinks about another voice: that phrase is skipped, not answered", async () => {
    const t = await knowsMe(await room());
    const mineAreHeard = t.slowly("me");
    t.verdict(() => "never");
    await t.says(ME);
    await t.says(TV, 1.05);
    expect([t.requests.length, t.turns()]).toEqual([1, []]);
    mineAreHeard();
    await t.wait(1);
    expect(t.signals[0]!.aborted).toBe(true);
    expect(t.skipped()).toHaveLength(1);
    await t.reply();
    await t.wait(ASK_MS);
    expect(t.texts()).toEqual(["me"]);
  });

  test("words of another voice that come after the user's newer phrase are shown as skipped without a question", async () => {
    const t = await knowsMe(await room());
    const tvIsHeard = t.slowly("tv");
    await t.says(TV);
    await t.says(ME);
    tvIsHeard();
    await t.wait(1);
    expect(t.requests).toEqual([]);
    expect(t.skipped()).toHaveLength(1);
    expect(t.texts()).toEqual(["me"]);
  });

  test("the voice and the words of the first half are both late: the user's halves are still one phrase", async () => {
    const t = await knowsMe(await room());
    const heardMe = t.slowly("me");
    t.worker.prints = () => new Promise(() => undefined);
    await t.says(ME);
    await t.mic(ME, 1.2);
    await t.mic(0, 0.4);
    heardMe();
    await t.wait(1);
    await t.wait(VOICE_WAIT_MS);
    expect(t.texts()).toEqual(["me"]);
    expect(t.out.some((m) => m.type === "barge_in")).toBe(false);
  });
});

describe("permissions", () => {
  test("while Engine waits for a yes or no, another voice is skipped without a question; the user's answer is taken", async () => {
    let waiting = false;
    const { bridge, consumed } = consent({ questionWaiting: () => waiting });
    const t = await knowsMe(await room({ bridge }));
    consumed.length = 0;
    waiting = true;
    await t.says(TV);
    expect(t.skipped()).toHaveLength(1);
    expect([t.requests, consumed]).toEqual([[], []]);
    await t.says(ME);
    expect(consumed).toEqual(["me"]);
  });

  test("a question that begins while the model thinks is not answered by the phrase", async () => {
    let waiting = false;
    const { bridge, consumed } = consent({ questionWaiting: () => waiting });
    const t = await knowsMe(await room({ bridge }));
    consumed.length = 0;
    t.verdict(() => "never");
    await t.says(TV);
    waiting = true;
    t.waiting[0]!("engine");
    await t.flush();
    expect([t.turns(), consumed]).toEqual([[], []]);
    expect(t.skipped()).toHaveLength(1);
  });

  test("a short yes to a card, still being recognized when another voice begins, is not lost", async () => {
    const t = await knowsMe(await room({ card: { waiting: () => true, isAnswer: (text) => text === "me" } }));
    const yesIsHeard = t.slowly("me");
    await t.mic(9_700, 0.2);
    await t.mic(0, 0.5);
    await t.says(TV, 1.1);
    yesIsHeard();
    await t.wait(1);
    expect(t.texts()).toEqual(["me"]);
    expect(t.skipped()).toHaveLength(1);
  });

  test("an accepted phrase of another voice and one answered through the button cannot consent", async () => {
    const { bridge, consumed } = consent();
    const t = await knowsMe(await room({ bridge }));
    consumed.length = 0;
    t.verdict(() => "engine");
    await t.says(TV);
    const accepted = t.turns()[0]!.turn_id;
    expect(t.session.gate.startedAt(accepted)).toBe(0);
    await t.reply();
    t.verdict(() => "others");
    await t.wait(3_000);
    await t.says(TV);
    const { turn_id } = t.skipped()[0]!;
    t.send({ type: "answer_skipped", turn_id });
    expect(t.turns().at(-1)!.turn_id).toBe(turn_id);
    expect(t.session.gate.startedAt(turn_id)).toBe(0);
    expect(consumed).toEqual([]);
    await t.says(ME, 0.8);
    expect(t.session.gate.startedAt(t.turns().at(-1)!.turn_id)).toBeGreaterThan(0);
  });
});

describe("Answer", () => {
  test("it opens a turn with the same id, once, and Engine's reply is spoken", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const { turn_id } = t.skipped()[0]!;
    t.send({ type: "answer_skipped", turn_id: "another" });
    expect(t.turns()).toEqual([]);
    t.send({ type: "answer_skipped", turn_id });
    t.send({ type: "answer_skipped", turn_id });
    await t.flush();
    expect(t.turns()).toEqual([{ type: "user_turn", turn_id, text: "tv", lang: "en" }]);
    await t.mic(0, FRAME_MS / 1_000);
    expect(t.state()).toBe("thinking");
    await t.reply(turn_id);
    expect(t.out).toContainEqual({ type: "speak_text", turn_id, text: "Fine." });
    expect(t.state()).toBe("listening");
  });

  test("it says the sample was wrong: the next phrase in that voice is answered without a question", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    t.send({ type: "answer_skipped", turn_id: t.skipped()[0]!.turn_id });
    await t.reply();
    await t.wait(5_000);
    t.requests.length = 0;
    await t.says(TV);
    expect(t.texts()).toEqual(["tv", "tv"]);
    expect(t.requests).toEqual([]);
  });

  test("only the last skipped phrase can be answered, and none after mute", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    await t.says(TV);
    const [first, second] = t.skipped();
    t.send({ type: "answer_skipped", turn_id: first!.turn_id });
    t.send({ type: "mute", muted: true });
    t.send({ type: "mute", muted: false });
    t.send({ type: "answer_skipped", turn_id: second!.turn_id });
    await t.flush();
    expect(t.turns()).toEqual([]);
  });

  test("a phrase skipped while the microphone is off is neither shown nor answered later", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "never");
    await t.says(TV);
    t.send({ type: "mute", muted: true });
    t.waiting[0]!("others");
    await t.flush();
    expect(t.skipped()).toEqual([]);
  });

  test("a window that never answers changes nothing: the talk goes on", async () => {
    const t = await knowsMe(await room());
    for (let i = 0; i < 4; i++) await t.says(TV);
    await t.says(ME);
    await t.reply();
    expect(t.texts()).toEqual(["me"]);
    expect(t.state()).toBe("listening");
  });
});

describe("Answer while somebody goes on speaking", () => {
  const talksOn = async (t: Room, who: number, phrases: number) => {
    for (let i = 0; i < phrases; i++) {
      await t.mic(who, 1.6);
      await t.mic(0, 0.224);
    }
  };
  const ids = (t: Room) => t.turns().map((m) => m.turn_id);

  test("a television that never pauses does not hold it: the turn opens at the press, before any later phrase", async () => {
    const t = await knowsMe(await room());
    await talksOn(t, TV, 3);
    await t.mic(TV, 1.2);
    const pressed = t.skipped().at(-1)!.turn_id;
    t.send({ type: "answer_skipped", turn_id: pressed });
    await t.flush();
    expect(ids(t)).toEqual([pressed]);
    await talksOn(t, TV, 12);
    expect(ids(t)[0]).toBe(pressed);
    expect(ids(t).filter((id) => id === pressed)).toHaveLength(1);
  });

  test("pressed while the user waits for an answer: it is next after that turn, however long the television talks", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    await t.says(ME);
    const mine = ids(t)[0]!;
    t.send({ type: "answer_skipped", turn_id: pressed });
    await t.flush();
    expect(ids(t)).toEqual([mine]);
    await t.reply(mine);
    expect(ids(t)).toEqual([mine, pressed]);
    await talksOn(t, TV, 12);
    expect(ids(t).slice(0, 2)).toEqual([mine, pressed]);
  });

  test("the voice stays known until the pressed phrase is answered: a television phrase before that is skipped, one after it is answered", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    t.send({ type: "answer_skipped", turn_id: pressed });
    await t.flush();
    await t.wait(2_500);
    await t.says(TV);
    expect(ids(t)).toEqual([pressed]);
    expect(t.skipped()).toHaveLength(2);
    await t.reply(pressed);
    await t.wait(2_500);
    await t.says(TV);
    expect(t.texts()).toEqual(["tv", "tv"]);
    expect(t.skipped()).toHaveLength(2);
  });

  test("pressed in the first moment of the user's own words, before their voice can be told: their turn comes first", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    await t.mic(ME, 0.6);
    t.send({ type: "answer_skipped", turn_id: pressed });
    await t.flush();
    expect(t.turns()).toEqual([]);
    await t.says(ME, 1);
    expect(t.texts()).toEqual(["me"]);
    await t.reply();
    expect(ids(t).at(-1)).toBe(pressed);
  });

  test("the user is the one who speaks, also when they went on after a pause: their turn comes first", async () => {
    for (const before of [0, 1.5]) {
      const t = await knowsMe(await room());
      await t.says(TV);
      const pressed = t.skipped()[0]!.turn_id;
      if (before > 0) await t.says(ME, before);
      await t.mic(ME, 1.2);
      const already = t.turns().length;
      t.send({ type: "answer_skipped", turn_id: pressed });
      await t.flush();
      expect(t.turns()).toHaveLength(already);
      await t.mic(0, 0.4);
      expect(t.texts().at(-1)).toBe("me");
      await t.reply();
      expect(ids(t).at(-1)).toBe(pressed);
    }
  });

  test("voice stops while the speaker is being told: nothing opens", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    await t.mic(TV, 1.2);
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    t.send({ type: "answer_skipped", turn_id: pressed });
    t.send({ type: "voice_stop" });
    came.resolve([new Float32Array([0, 1])]);
    await t.flush();
    expect(t.turns()).toEqual([]);
  });
});

describe("a wrong sample", () => {
  test("two phrases in a row that the model says are for Engine drop it: the third is answered at once", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "engine");
    for (let i = 0; i < 2; i++) {
      await t.says(TV);
      await t.reply();
      await t.wait(5_000);
    }
    t.requests.length = 0;
    await t.says(TV);
    expect(t.texts()).toEqual(["tv", "tv", "tv"]);
    expect(t.requests).toEqual([]);
  });

  test("the known voice between them keeps it", async () => {
    const t = await knowsMe(await room());
    t.verdict(() => "engine");
    for (const who of [TV, ME, TV, ME]) {
      await t.says(who);
      await t.reply();
      await t.wait(5_000);
    }
    t.verdict(() => "others");
    await t.says(TV);
    expect(t.skipped()).toHaveLength(1);
  });

  test("words for somebody else between two phrases for Engine keep it: they are not in a row", async () => {
    const t = await knowsMe(await room());
    for (const answer of ["engine", "others", "engine", "others"] as const) {
      t.verdict(() => answer);
      await t.says(TV);
      if (answer === "engine") await t.reply();
      await t.wait(5_000);
    }
    expect(t.skipped()).toHaveLength(2);
  });

  test("a phrase the user took back and went on with teaches as one phrase", async () => {
    const t = await room();
    await t.says(ME);
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
    await t.says(TV);
    expect(t.texts().at(-1)).toBe("tv");
  });
});

describe("Claude Code as the target", () => {
  test("nobody is asked about another voice: it goes on to Claude Code as before", async () => {
    const { bridge, forwarded } = consent();
    const t = await knowsMe(await room({ bridge }));
    t.send({ type: "voice_target", target: "claude_code" });
    await t.says(TV);
    expect(forwarded).toEqual(["tv"]);
    expect([t.requests, t.skipped()]).toEqual([[], []]);
  });

  test("the user's words to Claude Code are never sent to the brain model, also after the target is Engine again", async () => {
    const { bridge } = consent();
    const t = await room({ bridge });
    t.send({ type: "voice_target", target: "claude_code" });
    for (let i = 0; i < 2; i++) await t.says(ME);
    t.send({ type: "voice_target", target: "engine" });
    await t.wait(5_000);
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
    expect(t.requests).toEqual([]);
  });

  test("the voice is not learned while Claude Code is the target", async () => {
    const { bridge } = consent();
    const t = await room({ bridge });
    await t.says(ME);
    await t.reply();
    await t.wait(5_000);
    await t.says(ME);
    t.session.turnTaker!.endReply(t.turns()[1]!.turn_id);
    t.send({ type: "voice_target", target: "claude_code" });
    t.session.announce("The build is done.");
    await t.flush();
    t.worker.finish();
    await t.flush();
    expect(t.requests).toEqual([]);
    t.send({ type: "voice_target", target: "engine" });
    t.session.announce("The tests are green.");
    await t.flush();
    t.worker.finish();
    await t.flush();
    expect(t.requests).toHaveLength(2);
    await t.says(TV);
    expect(asked(t.requests[2]!)).toEqual({ engine_said: "Fine.", heard: "tv" });
  });

  test("a phrase skipped before the target changed: Answer forwards it", async () => {
    const { bridge, forwarded } = consent();
    const t = await knowsMe(await room({ bridge }));
    await t.says(TV);
    t.send({ type: "voice_target", target: "claude_code" });
    expect(forwarded).toEqual([]);
    const { turn_id } = t.skipped()[0]!;
    t.send({ type: "answer_skipped", turn_id });
    expect(forwarded).toEqual(["tv"]);
    expect(t.out).toContainEqual({ type: "bridge_turn", turn_id, text: "tv" });
    expect(t.turns()).toEqual([]);
  });
});

describe("silence", () => {
  const television = async (t: Room, seconds: number) => {
    for (let s = 0; s < seconds; s += 10) {
      await t.mic(TV, 9.7);
      await t.mic(0, 0.3);
    }
  };
  const ended = (t: Room) => t.out.some((m) => m.type === "voice_end");

  test("a television does not keep the conversation open; without a sample it does, as before", async () => {
    const known = await knowsMe(await room());
    await television(known, 100);
    expect(ended(known)).toBe(false);
    await television(known, 30);
    expect(known.out).toContainEqual({ type: "voice_end", reason: "silence" });
    const plain = await room({}, false);
    await television(plain, 130);
    expect(ended(plain)).toBe(false);
  }, 20_000);

  test("the two minutes run out while the user speaks: they are heard to the end", async () => {
    const t = await knowsMe(await room());
    await t.wait(110_000);
    await t.says(ME, 12);
    expect(ended(t)).toBe(false);
    expect(t.texts()).toEqual(["me"]);
  });
});

test("neither the words nor the voice of a skipped phrase reach the log or the trace", async () => {
  const lines: string[] = [];
  const spies = (["log", "error", "warn", "info", "debug"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => void lines.push(JSON.stringify(a))));
  try {
    const trace: TraceEntry[] = [];
    const t = await knowsMe(await room({ trace: { record: (e) => trace.push(e) } }));
    t.worker.hear = () => Promise.resolve({ text: "sekretnyi serial", lang: "en" });
    t.verdict(() => "others");
    await t.says(TV);
    expect(t.skipped()).toHaveLength(1);
    t.send({ type: "answer_skipped", turn_id: t.skipped()[0]!.turn_id });
    await t.reply();
    t.send({ type: "voice_stop" });
    const written = lines.join("\n") + JSON.stringify(trace);
    expect(written).not.toContain("sekretnyi");
    expect(written).not.toMatch(/voices?":|\[0,1\]|Float32/);
  } finally {
    for (const s of spies) s.mockRestore();
  }
});
