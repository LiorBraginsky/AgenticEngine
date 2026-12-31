import { describe, expect, test } from "bun:test";
import { loadLangStats } from "./text.js";
import type { SpokenLang } from "@agentic/voice-wire";
import { isMixedScript, TurnTaker, VAD_FRAME, type TakerState, type TurnWorker } from "./turn-taker.js";

class FakeWorker implements TurnWorker {
  turnProb = 0.2;
  sttLang = "uk";
  sttText: string | undefined;
  vadCalls = 0;
  vadResets = 0;
  sttAudio: number[] = [];
  sttAsked: { caption?: boolean; lang?: SpokenLang }[] = [];
  sttQueue: { text: string; lang: string; foreign?: SpokenLang }[] = [];
  sendsAudioAway = false;
  private leftover = new Int16Array(0);

  async vad(pcm: Int16Array): Promise<number[]> {
    this.vadCalls++;
    const all = new Int16Array(this.leftover.length + pcm.length);
    all.set(this.leftover);
    all.set(pcm, this.leftover.length);
    const probs: number[] = [];
    let i = 0;
    for (; i + VAD_FRAME <= all.length; i += VAD_FRAME) probs.push(all[i]! / 10000);
    this.leftover = all.slice(i);
    return probs;
  }
  async vadReset(): Promise<void> {
    this.vadResets++;
    this.leftover = new Int16Array(0);
  }
  async turn(): Promise<number> {
    return this.turnProb;
  }
  async stt(pcm: Int16Array, _prior?: string, opts: { caption?: boolean; lang?: SpokenLang } = {}): Promise<{ text: string; lang: string }> {
    this.sttAudio.push(pcm.length);
    this.sttAsked.push(opts);
    const queued = this.sttQueue.shift();
    if (queued) return queued;
    return { text: this.sttText ?? `utterance ${this.sttAudio.length}`, lang: this.sttLang };
  }
}

type Turn = { turnId: string; text: string; lang: SpokenLang; foreign?: SpokenLang; startedAt?: number };

function setup(opts: { bargeIn?: boolean; interim?: boolean; prior?: string } = {}) {
  const worker = new FakeWorker();
  let clock = 1_000_000;
  let ids = 0;
  const turns: Turn[] = [];
  const retracted: string[] = [];
  const kept: string[] = [];
  const states: TakerState[] = [];
  const errors: string[] = [];
  const turnErrors: string[] = [];
  const partials: string[] = [];
  let barges = 0;
  const taker = new TurnTaker({
    interim: opts.interim ?? false,
    prior: () => opts.prior ?? "",
    worker,
    now: () => clock,
    bargeIn: opts.bargeIn ?? true,
    newId: () => `t${++ids}`,
    events: {
      onState: (s) => states.push(s),
      onUserTurn: (t) => turns.push(t),
      onRetract: (id) => retracted.push(id),
      onTurnKept: (id) => kept.push(id),
      onBargeIn: () => barges++,
      onError: (code) => errors.push(code),
      onTurnError: (code) => turnErrors.push(code),
      onPartial: (text, draft) => partials.push(draft === 0 ? text : `${text.slice(0, -draft)}[${text.slice(-draft)}]`),
    },
  });
  async function say(p: number, secs: number): Promise<void> {
    const total = Math.round((secs * 16000) / VAD_FRAME);
    for (let done = 0; done < total; done += 4) {
      const n = Math.min(4, total - done);
      taker.feed(new Int16Array(n * VAD_FRAME).fill(Math.round(p * 10000)));
      clock += (n * VAD_FRAME * 1000) / 16000;
      await taker.settled();
    }
  }
  const silence = (secs: number) => say(0, secs);
  return {
    worker,
    taker,
    turns,
    retracted,
    kept,
    states,
    errors,
    turnErrors,
    partials,
    say,
    silence,
    barges: () => barges,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

describe("TurnTaker — ending a turn", () => {
  test("a turn carries when the user began it (voice approvals answer only after the question)", async () => {
    const t = setup();
    await t.silence(2.0);
    const before = t.now();
    await t.say(0.9, 1.0);
    await t.silence(1.3);
    expect(t.turns).toHaveLength(1);
    const started = t.turns[0]!.startedAt!;
    expect(started).toBeGreaterThanOrEqual(before);
    expect(started).toBeLessThan(before + 300);
  });

  test("plain turn: Smart Turn unsure (<0.5) → the turn ends after 1.2 s of silence, not before", async () => {
    const t = setup();
    await t.say(0.9, 1.0);
    expect(t.states).toEqual(["hearing"]);
    await t.silence(1.0);
    expect(t.turns).toHaveLength(0);
    await t.silence(0.3);
    expect(t.turns).toEqual([{ turnId: "t1", text: "utterance 1", lang: "uk", startedAt: expect.any(Number) }]);
    expect(t.states).toEqual(["hearing", "thinking"]);
    expect(t.worker.sttAudio).toHaveLength(1);
  });

  test("Smart Turn ≥ 0.9 ends the turn at the pause (0.2 s), long before the silence rules", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 1.0);
    await t.silence(0.3);
    expect(t.turns.map((x) => x.turnId)).toEqual(["t1"]);
  });

  test("mixed uk+en phrase: Smart Turn ≥ 0.9 is not trusted, the turn waits 0.8 s of silence", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    t.worker.sttText = "Окей, open the settings і";
    await t.say(0.9, 1.0);
    await t.silence(0.65);
    expect(t.turns).toHaveLength(0);
    await t.silence(0.25);
    expect(t.turns.map((x) => x.text)).toEqual(["Окей, open the settings і"]);
  });

  test("a single-script phrase still ends at the pause", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    t.worker.sttText = "Відкрий налаштування, будь ласка";
    await t.say(0.9, 1.0);
    await t.silence(0.3);
    expect(t.turns).toHaveLength(1);
  });

  test("≥ 0.9 waiting on STT: a failed STT still ends the turn and reports stt_failed", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    t.worker.stt = () => Promise.reject(new Error("boom"));
    await t.say(0.9, 1.0);
    await t.silence(0.3);
    expect(t.turns).toHaveLength(0);
    expect(t.turnErrors.length + t.errors.length).toBe(1);
    expect(t.taker.state).toBe("listening");
  });

  test("≥ 0.9 waiting on STT: speech resuming before the transcript arrives ends nothing early", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    let release: (v: { text: string; lang: string }) => void = () => undefined;
    const original = t.worker.stt.bind(t.worker);
    t.worker.stt = (pcm) => {
      if (t.worker.sttAudio.length === 0) {
        t.worker.sttAudio.push(pcm.length);
        return new Promise((r) => (release = r));
      }
      return original(pcm);
    };
    await t.say(0.9, 1.0);
    for (let i = 0; i < 2; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME));
    await t.taker.vadSettled();
    for (let i = 0; i < 4; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
    await t.taker.vadSettled();
    release({ text: "early", lang: "uk" });
    await t.taker.settled();
    expect(t.turns).toHaveLength(0);
    expect(t.taker.state).toBe("hearing");
    await t.silence(0.3);
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]!.text).not.toBe("early");
  });

  test("isMixedScript needs two letters of each script", () => {
    expect(isMixedScript("Відкрий Slack")).toBe(true);
    expect(isMixedScript("Окей, open it")).toBe(true);
    expect(isMixedScript("open the door")).toBe(false);
    expect(isMixedScript("відкрий двері")).toBe(false);
    expect(isMixedScript("вітамін C")).toBe(false);
  });

  test("Smart Turn 0.5–0.9 waits 0.8 s of silence", async () => {
    const t = setup();
    t.worker.turnProb = 0.7;
    await t.say(0.9, 1.0);
    await t.silence(0.65);
    expect(t.turns).toHaveLength(0);
    await t.silence(0.25);
    expect(t.turns).toHaveLength(1);
  });

  test("resumed speech discards the speculation; the turn uses a fresh STT of all the audio", async () => {
    const t = setup();
    await t.say(0.9, 0.5);
    await t.silence(0.4);
    expect(t.worker.sttAudio).toHaveLength(1);
    await t.say(0.9, 0.5);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]!.text).toBe("utterance 2");
    expect(t.worker.sttAudio).toHaveLength(2);
    expect(t.worker.sttAudio[1]!).toBeGreaterThan(t.worker.sttAudio[0]!);
  });

  test("hysteresis: 0.4 keeps speech going but does not start it", async () => {
    const t = setup();
    await t.say(0.4, 1.0);
    expect(t.states).toEqual([]);
    await t.say(0.9, 0.3);
    await t.say(0.4, 1.0);
    expect(t.worker.sttAudio).toHaveLength(0);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
  });

  test("a blip shorter than 0.25 s is dropped: no STT, back to listening", async () => {
    const t = setup();
    await t.say(0.9, 0.15);
    await t.silence(2.0);
    expect(t.turns).toHaveLength(0);
    expect(t.worker.sttAudio).toHaveLength(0);
    expect(t.states).toEqual(["hearing", "listening"]);
  });

  test("empty STT text: no user turn, back to listening", async () => {
    const t = setup();
    t.worker.stt = async () => ({ text: "  ", lang: "" });
    await t.say(0.9, 0.5);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(0);
    expect(t.states.at(-1)).toBe("listening");
  });

  test("a 65 s monologue is one turn: transcribed in parts of 30 s while the user talks, joined in order at the end", async () => {
    const t = setup();
    await t.say(0.9, 65);
    expect(t.turns).toEqual([]);
    expect(t.worker.sttAudio).toHaveLength(2);
    await t.silence(1.5);
    expect(t.retracted).toEqual([]);
    expect(t.barges()).toBe(0);
    expect(t.turns.map((x) => [x.turnId, x.text])).toEqual([["t1", "utterance 1 utterance 2 utterance 3"]]);
    for (const n of t.worker.sttAudio) expect(n / 16000).toBeLessThan(30.5);
    const total = t.worker.sttAudio.reduce((a, b) => a + b, 0) / 16000;
    expect(total).toBeGreaterThanOrEqual(65);
    expect(total).toBeLessThan(65 + 0.3 + 1.5);
  });

  test("the language that is not added stays with a phrase that goes on after a pause, and with one heard in parts", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    t.worker.sttQueue = [{ text: "first half of it", lang: "uk", foreign: "ru" }, { text: "the whole of it now", lang: "uk", foreign: "ru" }];
    await t.say(0.9, 1.0);
    await t.silence(0.5);
    await t.say(0.9, 1.0);
    await t.silence(1.5);
    expect(t.retracted).toEqual(["t1"]);
    expect(t.turns.map((x) => x.foreign)).toEqual(["ru", "ru"]);

    const long = setup();
    long.worker.sttQueue = [{ text: "a long first part", lang: "uk", foreign: "ru" }, { text: "", lang: "uk" }];
    await long.say(0.9, 35);
    await long.silence(1.5);
    expect(long.turns.map((x) => [x.text, x.foreign])).toEqual([["a long first part", "ru"]]);
  });

  test("a long turn keeps the moment the user began it", async () => {
    const t = setup();
    await t.silence(1.0);
    const before = t.now();
    await t.say(0.9, 40);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]!.startedAt!).toBeLessThan(before + 300);
  });

  test("a long turn ended too early and taken back keeps its first part", async () => {
    const t = setup();
    await t.say(0.9, 35);
    await t.silence(1.3);
    expect(t.turns.map((x) => x.text)).toEqual(["utterance 1 utterance 2"]);
    t.advance(500);
    await t.say(0.9, 1.0);
    await t.silence(1.5);
    expect(t.retracted).toEqual(["t1"]);
    expect(t.turns.at(-1)!.text).toMatch(/^utterance 1 utterance \d+$/);
    expect(t.turns).toHaveLength(2);
  });

  test("a long turn whose last part has no words takes its language from the text, not from the silence", async () => {
    const t = setup();
    await loadLangStats();
    t.worker.stt = async (pcm: Int16Array) =>
      pcm.length > 5 * 16000 ? { text: "Привіт, як справи? Що нового сьогодні?", lang: "uk" } : { text: "", lang: "en" };
    await t.say(0.9, 29.8);
    await t.silence(1.5);
    expect(t.turns.map((x) => [x.text, x.lang])).toEqual([["Привіт, як справи? Що нового сьогодні?", "uk"]]);
  });

  test("a turn taken back and continued for long: the carried audio counts towards the first part, none of it is cut off", async () => {
    const t = setup();
    await t.say(0.9, 29);
    await t.silence(1.3);
    expect(t.turns).toHaveLength(1);
    t.advance(500);
    const before = t.worker.sttAudio.length;
    await t.say(0.9, 31);
    await t.silence(1.5);
    expect(t.retracted).toEqual(["t1"]);
    for (const n of t.worker.sttAudio.slice(before)) expect(n / 16000).toBeLessThan(35);
    expect(t.turns).toHaveLength(2);
    expect(t.turns.at(-1)!.startedAt).toBe(t.turns[0]!.startedAt!);
  });

  test("a 30 s turn taken back by a blip is still answered", async () => {
    const t = setup();
    await t.say(0.9, 29.5);
    await t.silence(1.3);
    expect(t.turns).toHaveLength(1);
    t.advance(500);
    t.taker.feed(new Int16Array(7 * VAD_FRAME).fill(9000));
    await t.taker.settled();
    await t.silence(3);
    expect(t.retracted).toEqual(["t1"]);
    expect(t.turns).toHaveLength(2);
    expect(t.turnErrors).toEqual([]);
  });

  test("a part that fails after its turn was taken back is one turn error, not two", async () => {
    const t = setup();
    const ok = t.worker.stt.bind(t.worker);
    let failPart: (() => void) | undefined;
    let calls = 0;
    t.worker.stt = (pcm: Int16Array) =>
      ++calls === 1 ? new Promise((_, reject) => (failPart = () => reject(new Error("stt failed (RuntimeError)")))) : ok(pcm);
    await t.say(0.9, 35);
    for (let i = 0; i < 12; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME));
      t.advance(128);
      await t.taker.vadSettled();
    }
    t.advance(500);
    for (let i = 0; i < 8; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
      t.advance(128);
      await t.taker.vadSettled();
    }
    for (let i = 0; i < 12; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME));
      t.advance(128);
      await t.taker.vadSettled();
    }
    failPart?.();
    await t.taker.settled();
    expect(t.turns).toEqual([]);
    expect(t.turnErrors).toEqual(["stt_failed"]);
  });

  test("a failed part fails the turn (a turn error), and the next turn works", async () => {
    const t = setup();
    const ok = t.worker.stt.bind(t.worker);
    let calls = 0;
    t.worker.stt = (pcm: Int16Array) => (++calls === 1 ? Promise.reject(new Error("stt failed (RuntimeError)")) : ok(pcm));
    await t.say(0.9, 35);
    await t.silence(1.5);
    expect(t.turns).toEqual([]);
    expect(t.turnErrors).toEqual(["stt_failed"]);
    await t.say(0.9, 0.5);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
  });

  test("speech that never stops is force-ended after 5 minutes and goes on as a new turn", async () => {
    const t = setup();
    await t.say(0.9, 310);
    expect(t.turns.map((x) => x.turnId)).toEqual(["t1"]);
    expect(t.turns[0]!.text.split(" utterance").length).toBeGreaterThanOrEqual(10);
    expect(t.retracted).toEqual([]);
    expect(t.barges()).toBe(0);
  });

  test("one failed STT drops that turn only: a turn error, not a session error, and the next turn works", async () => {
    const t = setup();
    const ok = t.worker.stt.bind(t.worker);
    t.worker.stt = () => Promise.reject(new Error("stt failed (RuntimeError)"));
    await t.say(0.9, 0.5);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(0);
    expect(t.errors).toEqual([]);
    expect(t.turnErrors).toEqual(["stt_failed"]);
    expect(t.states.at(-1)).toBe("listening");
    t.worker.stt = ok;
    await t.say(0.9, 0.5);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
  });

  test("the transcript tells the language when STT names none", async () => {
    await loadLangStats();
    const t = setup();
    t.worker.sttLang = "";
    t.worker.stt = async () => ({ text: "Привет, как дела? Давай поговорим по-русски", lang: "" });
    await t.say(0.9, 0.5);
    await t.silence(1.5);
    expect(t.turns[0]!.lang).toBe("ru");
  });

  test("reset (mute) forgets the utterance in progress and resets the worker VAD", async () => {
    const t = setup();
    await t.say(0.9, 0.5);
    t.taker.reset();
    await t.taker.settled();
    await t.silence(2);
    expect(t.turns).toHaveLength(0);
    expect(t.worker.vadResets).toBe(1);
    expect(t.states.at(-1)).toBe("listening");
  });
});

describe("TurnTaker — barge-in and retraction", () => {
  async function turnAndSpeak(t: ReturnType<typeof setup>) {
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    expect(t.turns).toHaveLength(1);
    const id = t.turns[0]!.turnId;
    expect(t.taker.beginReply(id)).toBe(true);
    t.taker.addPlayback(24000 * 10);
    expect(t.taker.state).toBe("speaking");
    return id;
  }

  test("barge-in while speaking needs 0.45 s of sustained speech (echo guard), then cancels speech", async () => {
    const t = setup();
    await turnAndSpeak(t);
    t.advance(3000);
    await t.say(0.9, 0.3);
    expect(t.barges()).toBe(0);
    expect(t.taker.state).toBe("speaking");
    await t.say(0.9, 0.26);
    expect(t.barges()).toBe(1);
    expect(t.taker.state).toBe("hearing");
    expect(t.retracted).toEqual([]);
    await t.say(0.9, 0.5);
    expect(t.barges()).toBe(1);
  });

  test("speech within 2 s of a turn end, before its reply speaks → retract and merge the audio", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const first = t.turns[0]!.turnId;
    const firstAudio = t.worker.sttAudio[0]!;
    t.advance(1000);
    t.worker.turnProb = 0.2;
    await t.say(0.9, 0.5);
    expect(t.retracted).toEqual([first]);
    expect(t.barges()).toBe(0);
    expect(t.taker.beginReply(first)).toBe(false);
    await t.silence(1.5);
    expect(t.turns).toHaveLength(2);
    const merged = t.worker.sttAudio.at(-1)!;
    expect(merged).toBeGreaterThan(firstAudio + 3200 + 0.5 * 16000 - 1);
    expect(t.taker.beginReply(t.turns[1]!.turnId)).toBe(true);
  });

  test("a retraction before the transcript arrived emits no turn_retracted and no stale user_turn", async () => {
    const t = setup();
    t.worker.turnProb = 0.7;
    let release: (v: { text: string; lang: string }) => void = () => undefined;
    const original = t.worker.stt.bind(t.worker);
    t.worker.stt = (pcm) => {
      if (t.worker.sttAudio.length === 0) {
        t.worker.sttAudio.push(pcm.length);
        return new Promise((r) => (release = r));
      }
      return original(pcm);
    };
    await t.say(0.9, 0.6);
    for (let i = 0; i < 2; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME));
    await t.taker.vadSettled();
    for (let i = 0; i < 100; i++) await Promise.resolve();
    for (let i = 0; i < 6; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME));
    await t.taker.vadSettled();
    for (let i = 0; i < 100 && t.taker.state !== "thinking"; i++) await Promise.resolve();
    expect(t.taker.state).toBe("thinking");
    t.advance(500);
    t.worker.turnProb = 0.2;
    for (let i = 0; i < 4; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
    await t.taker.vadSettled();
    expect(t.taker.state).toBe("hearing");
    release({ text: "stale", lang: "uk" });
    await t.taker.settled();
    expect(t.retracted).toEqual([]);
    expect(t.turns.map((x) => x.text)).not.toContain("stale");
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
  });

  test("speech 2 s or more after a turn end while its reply is pending → barge_in, reply superseded", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const first = t.turns[0]!.turnId;
    expect(t.taker.state).toBe("thinking");
    t.advance(2000);
    await t.say(0.9, 0.3);
    expect(t.barges()).toBe(1);
    expect(t.retracted).toEqual([]);
    expect(t.taker.beginReply(first)).toBe(false);
  });

  test("the reply already speaks: speech within 2 s still continues the turn (echo guard 0.45 s), the reply stops", async () => {
    const t = setup();
    const id = await turnAndSpeak(t);
    await t.say(0.9, 0.3);
    expect(t.retracted).toEqual([]);
    expect(t.taker.state).toBe("speaking");
    await t.say(0.9, 0.26);
    expect(t.retracted).toEqual([id]);
    expect(t.barges()).toBe(0);
    expect(t.taker.state).toBe("hearing");
    expect(t.taker.window.fate(id)).toBe("retracted");
    await t.silence(1.5);
    expect(t.turns).toHaveLength(2);
    expect(t.taker.beginReply(t.turns[1]!.turnId)).toBe(true);
  });

  test("barge-in disabled: mic input is ignored while speaking, heard again after playback", async () => {
    const t = setup({ bargeIn: false });
    const id = await turnAndSpeak(t);
    const vadBefore = t.worker.vadCalls;
    await t.say(0.9, 1.0);
    await t.silence(1.5);
    expect(t.barges()).toBe(0);
    expect(t.worker.vadCalls).toBe(vadBefore);
    expect(t.turns).toHaveLength(1);
    t.taker.endReply(id);
    t.advance(10_000);
    t.taker.tick();
    expect(t.taker.state).toBe("listening");
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    expect(t.turns).toHaveLength(2);
  });

  test("speaking → listening once playback should be over", async () => {
    const t = setup();
    const id = await turnAndSpeak(t);
    t.taker.endReply(id);
    expect(t.taker.state).toBe("speaking");
    t.advance(9_999);
    t.taker.tick();
    expect(t.taker.state).toBe("speaking");
    t.advance(2);
    t.taker.tick();
    expect(t.taker.state).toBe("listening");
  });
});

describe("TurnTaker — captions (interim transcripts)", () => {
  test("interim off (default): only the pause speculation gives a caption, and no extra STT runs", async () => {
    const t = setup();
    await t.say(0.9, 2.5);
    expect(t.partials).toEqual([]);
    await t.silence(1.5);
    expect(t.partials).toEqual(["utterance 1"]);
    expect(t.worker.sttAudio).toHaveLength(1);
    expect(t.turns.map((x) => x.text)).toEqual(["utterance 1"]);
  });

  test("interim on: one caption per second of speech: words heard the same twice are sure, the rest is a [draft] without its last word", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 2.2);
    expect(t.partials).toEqual(["[utterance]", "utterance"]);
    expect(t.worker.sttAudio[1]!).toBeGreaterThan(t.worker.sttAudio[0]!);
    expect(t.turns).toHaveLength(0);
    await t.silence(1.5);
    expect(t.partials.at(-1)).toBe("utterance 3");
    expect(t.turns.map((x) => x.text)).toEqual(["utterance 3"]);
  });

  test("never two interim STTs at once: a slow one skips the next slot", async () => {
    const t = setup({ interim: true });
    let release: (() => void) | undefined;
    const realStt = t.worker.stt.bind(t.worker);
    let calls = 0;
    t.worker.stt = async (pcm: Int16Array) => {
      calls++;
      if (calls === 1) await new Promise<void>((r) => (release = r));
      return realStt(pcm);
    };
    for (let i = 0; i < 20; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
      t.advance(128);
      await t.taker.vadSettled();
    }
    expect(calls).toBe(1);
    release?.();
    await t.taker.settled();
    expect(t.partials).toEqual(["[utterance]"]);
  });

  test("an interim answer that lands after its utterance was dropped is not shown", async () => {
    const t = setup({ interim: true });
    let release: (() => void) | undefined;
    const realStt = t.worker.stt.bind(t.worker);
    t.worker.stt = async (pcm: Int16Array) => {
      await new Promise<void>((r) => (release = r));
      return realStt(pcm);
    };
    for (let i = 0; i < 9; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
      t.advance(128);
      await t.taker.vadSettled();
    }
    t.taker.reset();
    release?.();
    await t.taker.settled();
    expect(t.partials).toEqual([]);
  });

  test("captions go on for as long as the user talks", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 25);
    expect(t.partials.length).toBeGreaterThanOrEqual(22);
  });

  const SEC = 16000;

  test("a caption transcribes only its open window: the work per caption stays flat however long the user talks", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 14);
    const interim = [...t.worker.sttAudio];
    expect(interim.length).toBeGreaterThanOrEqual(12);
    expect(Math.max(...interim)).toBeLessThanOrEqual(4.5 * SEC);
    expect(interim.reduce((a, b) => a + b, 0)).toBeLessThan(40 * SEC);
    await t.silence(1.5);
    expect(t.worker.sttAudio.length).toBe(interim.length + 1);
    expect(t.worker.sttAudio.at(-1)!).toBeGreaterThan(13.5 * SEC);
    expect(t.turns).toHaveLength(1);
  });

  test("the caption keeps the text of closed windows and adds the open one", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 6.2);
    expect(t.partials).toEqual([
      "[utterance]",
      "utterance",
      "utterance 3",
      "utterance 3 [utterance]",
      "utterance 3 utterance",
      "utterance 3 utterance 6",
    ]);
  });

  test("a full window is closed at the quietest recent frame, and the next one starts there", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 2.5);
    await t.say(0.6, 0.128);
    await t.say(0.9, 2.5);
    const calls = t.worker.sttAudio;
    expect(calls[2]).toBe(Math.round((2.5 * SEC) / VAD_FRAME) * VAD_FRAME + 4 * VAD_FRAME);
    expect(calls[3]!).toBeLessThan(1.6 * SEC);
  });

  test("a continued turn: the caption starts with what was already heard, and only new audio is transcribed", async () => {
    const t = setup({ interim: true });
    t.worker.turnProb = 0.95;
    t.worker.sttText = "first part";
    await t.say(0.9, 1.5);
    await t.silence(0.6);
    expect(t.turns.map((x) => x.text)).toEqual(["first part"]);
    t.worker.sttText = "and more";
    const before = t.worker.sttAudio.length;
    await t.say(0.9, 1.3);
    expect(t.retracted).toEqual(["t1"]);
    expect(t.partials.at(-1)).toBe("first part [and]");
    expect(t.worker.sttAudio.slice(before).every((n) => n < 1.6 * SEC)).toBe(true);
  });

  test("a failed caption is dropped quietly: no unhandled rejection, no error, and the next caption and the turn still come", async () => {
    const t = setup({ interim: true });
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => void unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);
    try {
      const realStt = t.worker.stt.bind(t.worker);
      let calls = 0;
      t.worker.stt = async (pcm: Int16Array) => {
        if (++calls === 1) throw new Error("caption STT failed");
        return realStt(pcm);
      };
      while (calls === 0) {
        t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
        t.advance(128);
        await t.taker.vadSettled();
      }
      await new Promise<void>((r) => setImmediate(r));
      expect(unhandled).toEqual([]);
      expect(t.partials).toEqual([]);
      await t.say(0.9, 1.2);
      expect(t.partials).toEqual(["[utterance]"]);
      await t.silence(1.5);
      expect(t.turns).toHaveLength(1);
      expect([...t.errors, ...t.turnErrors]).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  const guess = (text: string, lang = "uk") => ({ text, lang });

  test("a first guess in another language is not shown; once words are sure, the phrase's language is held", async () => {
    const t = setup({ interim: true, prior: "uk" });
    t.worker.sttQueue = [guess("Такие батьки можете", "ru"), guess("Такі батьки можуть вирі"), guess("Такі батьки можуть вирішити створити")];
    await t.say(0.9, 3.0);
    expect(t.partials).toEqual(["[Такі батьки можуть]"]);
    await t.say(0.9, 0.3);
    expect(t.worker.sttAsked).toEqual([{ caption: true }, { caption: true }, { caption: true }]);
    expect(t.partials.at(-1)).toBe("Такі батьки можуть вирішити створити");
    await t.say(0.9, 1.0);
    expect(t.worker.sttAsked.at(-1)).toEqual({ caption: true, lang: "uk" });
    await t.silence(1.5);
    expect(t.worker.sttAsked.at(-1)).toEqual({});
  });

  test("the better text of a pause stays when the user talks on, and only what follows is heard again", async () => {
    const t = setup({ interim: true });
    t.worker.sttQueue = [guess("план ухудовування"), guess("план всиновлення")];
    await t.say(0.9, 1.5);
    await t.silence(0.5);
    expect(t.partials).toEqual(["[план]", "план всиновлення"]);
    t.worker.sttQueue = [guess("і ще щось"), guess("і ще щось інше")];
    await t.say(0.9, 2.2);
    expect(t.partials.slice(2)).toEqual(["план всиновлення [і ще]", "план всиновлення і ще щось"]);
    expect(t.worker.sttAudio.slice(2).every((n) => n < 3 * SEC)).toBe(true);
    expect(t.turns).toEqual([]);
  });

  test("the text of a pause that is ready only after the user talks on is still used", async () => {
    const t = setup({ interim: true });
    t.worker.sttQueue = [guess("план ухудовування"), guess("план всиновлення")];
    const realStt = t.worker.stt.bind(t.worker);
    let release: (() => void) | undefined;
    t.worker.stt = async (pcm, prior, opts) => {
      const heard = await realStt(pcm, prior, opts);
      if (!opts?.caption) await new Promise<void>((r) => (release = r));
      return heard;
    };
    await t.say(0.9, 1.2);
    await t.silence(0.4);
    await t.say(0.9, 0.3);
    expect(t.partials).toEqual(["[план]"]);
    release?.();
    await t.say(0.9, 0.2);
    expect(t.partials).toEqual(["[план]", "план всиновлення"]);
  });

  test("a pause heard before the phrase was known to continue the last turn keeps that turn's words", async () => {
    const t = setup({ interim: true });
    t.worker.turnProb = 0.95;
    t.worker.sttText = "first part";
    await t.say(0.9, 1.0);
    await t.silence(0.6);
    expect(t.turns.map((x) => x.text)).toEqual(["first part"]);
    expect(t.taker.beginReply("t1")).toBe(true);
    t.worker.turnProb = 0.2;
    const realStt = t.worker.stt.bind(t.worker);
    let release: (() => void) | undefined;
    t.worker.stt = async (pcm, prior, opts) => {
      const heard = await realStt(pcm, prior, opts);
      if (!opts?.caption) await new Promise<void>((r) => (release = r));
      return heard;
    };
    t.worker.sttText = "and";
    await t.say(0.9, 0.3);
    await t.silence(0.25);
    await t.say(0.9, 0.3);
    expect(t.retracted).toEqual(["t1"]);
    release?.();
    await t.say(0.9, 0.2);
    expect(t.partials.at(-1)).toBe("first part and");
  });

  test("a pause's text that comes after newer words were shown does not take them away", async () => {
    const t = setup({ interim: true });
    t.worker.sttQueue = [guess("a b"), guess("a b"), guess("a b c d e")];
    const realStt = t.worker.stt.bind(t.worker);
    let release: (() => void) | undefined;
    t.worker.stt = async (pcm, prior, opts) => {
      const heard = await realStt(pcm, prior, opts);
      if (!opts?.caption) await new Promise<void>((r) => (release = r));
      return heard;
    };
    await t.say(0.9, 1.2);
    await t.silence(0.3);
    await t.say(0.9, 0.7);
    const shown = t.partials.at(-1);
    expect(shown).toBe("a b [c d]");
    release?.();
    await t.say(0.9, 0.1);
    expect(t.partials.at(-1)).toBe(shown!);
  });

  test("a pause's text still counts when the caption after it heard nothing", async () => {
    const t = setup({ interim: true });
    t.worker.sttQueue = [guess("план ухудовування"), guess("план всиновлення"), guess("")];
    const realStt = t.worker.stt.bind(t.worker);
    let release: (() => void) | undefined;
    t.worker.stt = async (pcm, prior, opts) => {
      const heard = await realStt(pcm, prior, opts);
      if (!opts?.caption) await new Promise<void>((r) => (release = r));
      return heard;
    };
    await t.say(0.9, 1.2);
    await t.silence(0.3);
    await t.say(0.9, 0.7);
    expect(t.worker.sttQueue).toEqual([]);
    release?.();
    await t.say(0.9, 0.1);
    expect(t.partials.at(-1)).toBe("план всиновлення");
  });

  test("a blip gives no caption", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 0.2);
    await t.silence(1);
    expect(t.partials).toEqual([]);
  });
});

describe("TurnTaker — continuation window (a pause inside a phrase)", () => {
  test("«Remind me tomorrow morning… [2 s] …to call mum»: one turn, the first half taken back and never final", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 1.2);
    await t.silence(0.3);
    expect(t.turns).toHaveLength(1);
    const half = t.turns[0]!.turnId;
    expect(t.taker.window.fate(half)).toBe("open");
    expect(t.taker.beginReply(half)).toBe(true);
    t.taker.addPlayback(24000 * 4);
    await t.silence(1.7);
    expect(t.taker.window.fate(half)).toBe("open");
    t.worker.turnProb = 0.2;
    await t.say(0.9, 1.5);
    expect(t.retracted).toEqual([half]);
    expect(t.kept).toEqual([]);
    expect(t.taker.window.fate(half)).toBe("retracted");
    await t.silence(1.5);
    expect(t.turns).toHaveLength(2);
    const whole = t.turns[1]!.turnId;
    expect(t.worker.sttAudio.at(-1)!).toBeGreaterThan(Math.round(2.7 * 16000));
    expect(t.taker.window.fate(whole)).toBe("open");
    await t.silence(3.1);
    expect(t.taker.window.fate(whole)).toBe("kept");
    expect(t.kept).toEqual([whole]);
  });

  test("silence through the window keeps the turn, once", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const id = t.turns[0]!.turnId;
    await t.silence(1.5);
    expect(t.kept).toEqual([]);
    await t.silence(0.6);
    expect(t.kept).toEqual([id]);
    expect(t.taker.window.fate(id)).toBe("kept");
    await t.silence(2.0);
    expect(t.kept).toEqual([id]);
  });

  test("speech that began inside the window decides it: a blip keeps the turn, it is not continued", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const id = t.turns[0]!.turnId;
    await t.silence(1.6);
    await t.say(0.9, 0.13);
    t.advance(500);
    t.taker.tick();
    expect(t.taker.window.fate(id)).toBe("open");
    await t.silence(0.5);
    expect(t.taker.window.fate(id)).toBe("kept");
    expect(t.retracted).toEqual([]);
  });

  test("speech after the window does not continue the turn: kept, then a new turn", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const id = t.turns[0]!.turnId;
    t.taker.endReply(id);
    await t.silence(2.1);
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    expect(t.retracted).toEqual([]);
    expect(t.kept[0]).toBe(id);
    expect(t.turns).toHaveLength(2);
  });

  test("muting keeps the open turn: the user cannot go on with it", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const id = t.turns[0]!.turnId;
    t.taker.reset();
    expect(t.taker.window.fate(id)).toBe("kept");
    expect(t.kept).toEqual([id]);
  });

  test("barge-in off and the reply speaking: the window ends with the turn kept (the mic is deaf)", async () => {
    const t = setup({ bargeIn: false });
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const id = t.turns[0]!.turnId;
    expect(t.taker.beginReply(id)).toBe(true);
    t.taker.addPlayback(24000 * 10);
    await t.say(0.9, 3.2);
    expect(t.taker.window.fate(id)).toBe("kept");
    expect(t.retracted).toEqual([]);
  });

  test("a turn heard as nothing closes its window: speech right after it is a new turn", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    t.worker.sttText = "";
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    expect(t.turns).toEqual([]);
    t.worker.sttText = undefined;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    expect(t.retracted).toEqual([]);
    expect(t.turns).toHaveLength(1);
    expect(t.worker.sttAudio.at(-1)!).toBeLessThan(Math.round(1.3 * 16000));
  });

  test("a turn cut by the 5 minute cap is final at once", async () => {
    const t = setup();
    await t.say(0.9, 300.2);
    expect(t.kept).toHaveLength(1);
  });
});

describe("when the audio goes to a cloud service", () => {
  test("a phrase is sent once, when it is judged finished: no captions, nothing at a short pause", async () => {
    const t = setup({ interim: true });
    t.worker.sendsAudioAway = true;
    await t.say(0.9, 4);
    await t.say(0, 0.3);
    expect(t.worker.sttAudio).toHaveLength(0);
    await t.say(0.9, 2);
    expect(t.worker.sttAudio).toHaveLength(0);
    await t.say(0, 1.5);
    expect(t.worker.sttAudio).toHaveLength(1);
    expect(t.turns.map((x) => x.text)).toEqual(["utterance 1"]);
  });

  test("a sure end of the phrase does not wait for the longer silence", async () => {
    const t = setup();
    t.worker.sendsAudioAway = true;
    t.worker.turnProb = 0.95;
    await t.say(0.9, 1);
    await t.say(0, 0.3);
    expect(t.turns).toHaveLength(1);
    expect(t.worker.sttAudio).toHaveLength(1);
  });
});
