import { afterEach, expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import type { Ears, Heard, ReplyEvents, Turn } from "./brain.js";
import { Duet } from "./duet.js";
import type { ServerMessage } from "./wire.js";

const FRAME = 512;
const FRAME_MS = 32;

type Ask = { ears: Ears; draft: string; history: readonly Turn[]; events: ReplyEvents; signal: AbortSignal; finish: () => void };

function rig(opts: { ears?: Ears; parakeet?: string; floor?: boolean; turn?: number } = {}) {
  let clock = 1_000;
  const asks: Ask[] = [];
  const sent: ServerMessage[] = [];
  const spoken: { text: string; lang: SpokenLang }[] = [];
  let audio = 0;
  const duet = new Duet({
    worker: {
      ensureLoaded: async () => undefined,
      vad: async (pcm) => Array.from({ length: Math.floor(pcm.length / FRAME) }, (_, i) => (pcm[i * FRAME] === 0 ? 0.05 : 0.9)),
      vadReset: async () => undefined,
      turn: async () => opts.turn ?? 0.95,
      stt: async () => ({ text: opts.parakeet ?? "Гуд морнинг", lang: "" }),
      tts: (text, lang, onChunk) => {
        spoken.push({ text, lang });
        onChunk(new Int16Array(24_000).fill(1));
        return { done: Promise.resolve(), cancel: () => undefined };
      },
    },
    brain: {
      wantsTheFloor: async () => opts.floor ?? true,
      answer: (_pcm, said: Heard, events, signal) =>
        new Promise<void>((resolve) => {
          asks.push({ ears: said.ears, draft: said.draft, history: said.history, events, signal, finish: resolve });
          signal.addEventListener("abort", () => resolve());
        }),
    },
    voices: { stt: "x", tts: {} },
    languages: ["en", "uk", "pl"],
    languageNames: ["English", "Ukrainian", "Polish"],
    send: (m) => sent.push(m),
    sendAudio: (pcm) => (audio += pcm.length),
    now: () => clock,
    ...(opts.ears ? { ears: opts.ears } : {}),
  });
  open.push(duet);
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  const mic = async (value: number, ms: number) => {
    for (let t = 0; t < ms; t += FRAME_MS) {
      clock += FRAME_MS;
      duet.feed(new Int16Array(FRAME).fill(value));
      await flush();
    }
  };
  return {
    duet,
    asks,
    sent,
    spoken,
    talk: (ms: number) => mic(3_000, ms),
    hush: (ms: number) => mic(0, ms),
    flush,
    audio: () => audio,
    of: <T extends ServerMessage["type"]>(type: T) => sent.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type),
  };
}

const open: Duet[] = [];
afterEach(() => {
  for (const d of open.splice(0)) d.close();
});

async function reply(r: ReturnType<typeof rig>, heard: string, text: string, lang = "English") {
  const ask = r.asks.at(-1);
  expect(ask).toBeDefined();
  ask?.events.onHeard(heard, lang);
  ask?.events.onReply(text);
  ask?.finish();
  await r.flush();
}

test("what Gemma heard is the turn, Parakeet's text is only shown beside it", async () => {
  const r = rig();
  await r.talk(600);
  await r.hush(300);
  await reply(r, "Good morning.", "Good morning! How are you?");
  expect(r.of("user").map((m) => m.heard)).toEqual([{ engine: "Good morning.", parakeet: "Гуд морнинг" }]);
  expect(r.spoken.map((s) => s.text)).toEqual(["Good morning!", "How are you?"]);
  expect(r.spoken.map((s) => s.lang)).toEqual(["en", "en"]);
  expect(r.audio()).toBe(48_000);
  expect(r.duet.turns).toEqual([{ lang: "English", user: "Good morning.", engine: "Good morning! How are you?" }]);
});

test("the answer is prepared during an unsure pause and stays silent until the turn ends", async () => {
  const r = rig({ turn: 0.2 });
  await r.talk(600);
  await r.hush(300);
  await reply(r, "Tell me about Krakow.", "Krakow is an old city.");
  expect(r.spoken).toHaveLength(1);
  expect(r.audio()).toBe(0);
  expect(r.of("user")).toHaveLength(0);
  await r.hush(1_300);
  expect(r.of("user")).toHaveLength(1);
  expect(r.audio()).toBe(24_000);
});

test("going on after a pause throws the early answer away", async () => {
  const r = rig({ turn: 0.2 });
  await r.talk(600);
  await r.hush(300);
  await r.talk(600);
  await r.hush(300);
  expect(r.asks).toHaveLength(2);
  expect(r.asks[0]?.signal.aborted).toBe(true);
  await reply(r, "Tell me about Krakow and Lviv.", "Both are lovely.");
  await r.hush(1_300);
  expect(r.of("user").map((m) => m.heard.engine)).toEqual(["Tell me about Krakow and Lviv."]);
  expect(r.duet.turns).toHaveLength(1);
});

test("talking over the answer stops it, and the memory keeps only what was said aloud", async () => {
  const r = rig();
  await r.talk(600);
  await r.hush(300);
  await reply(r, "Tell me a story.", "Once there was a fox. It lived in a wood. It was red. It had a den. The end came soon.");
  await r.hush(3_100);
  await r.talk(600);
  expect(r.of("flush")).toHaveLength(1);
  const said = r.duet.turns[0]?.engine ?? "";
  expect(said).toStartWith("Once there was a fox.");
  expect(said).not.toContain("The end came soon.");
});

test("a short nod over the answer turns it down but does not stop it", async () => {
  const r = rig({ floor: false, parakeet: "угу" });
  await r.talk(600);
  await r.hush(300);
  await reply(r, "Tell me a story.", "One is here. Two is here. Three is here. Four is here. Five is here. Six is here. Seven is here.");
  await r.hush(3_100);
  await r.talk(320);
  await r.hush(600);
  expect(r.of("duck").map((m) => m.on)).toEqual([true, false]);
  expect(r.of("nod")).toEqual([{ type: "nod", text: "угу" }]);
  expect(r.of("flush")).toHaveLength(0);
  expect(r.of("user")).toHaveLength(1);
});

test("a short stop over the answer stops it and becomes a turn", async () => {
  const r = rig({ floor: true, parakeet: "стоп" });
  await r.talk(600);
  await r.hush(300);
  await reply(r, "Розкажи казку.", "Раз є тут. Два є тут. Три є тут. Чотири є тут. Пʼять є тут. Шість є тут. Сім є тут.", "Ukrainian");
  await r.hush(3_100);
  await r.talk(320);
  await r.hush(600);
  expect(r.of("flush")).toHaveLength(1);
  await reply(r, "Стоп.", "Добре.", "Ukrainian");
  expect(r.of("user").map((m) => m.heard.engine)).toEqual(["Розкажи казку.", "Стоп."]);
});

test("a noise that neither model can read is not a turn", async () => {
  const r = rig({ parakeet: "" });
  await r.talk(600);
  await r.hush(1_500);
  expect(r.of("user")).toHaveLength(0);
  expect(r.asks[0]?.signal.aborted).toBe(true);
});

test.each(["text", "both"] as const)("with ears set to %s the brain waits for Parakeet's text", async (ears) => {
  const r = rig({ ears });
  await r.talk(600);
  await r.hush(300);
  expect(r.asks.map((a) => [a.ears, a.draft])).toEqual([[ears, "Гуд морнинг"]]);
});

test("the voice follows the language the brain named, even when the words look like another one", async () => {
  const r = rig();
  await r.talk(600);
  await r.hush(300);
  await reply(r, "Dzien dobry.", "Hotel Krakow.", "Polish");
  expect(r.spoken.map((s) => s.lang)).toEqual(["pl"]);
  expect(r.of("user").map((m) => m.lang)).toEqual(["pl"]);
});
