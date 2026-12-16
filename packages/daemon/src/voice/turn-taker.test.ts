import { describe, expect, test } from "bun:test";
import { loadLangStats } from "./text.js";
import type { SpokenLang } from "@agentic/voice-wire";
import { isMixedScript, TurnTaker, VAD_FRAME, type TakerState, type TurnWorker } from "./turn-taker.js";

/**
 * Fake worker: the VAD probability of a 512-sample frame is its first sample / 10000, so a test
 * "speaks" by feeding frames filled with round(p * 10000). Smart Turn and STT answers are scripted.
 * Everything resolves at once; `taker.settled()` drains the queue, so no test sleeps.
 */
class FakeWorker implements TurnWorker {
  turnProb = 0.2;
  sttLang = "uk";
  sttText: string | undefined;
  vadCalls = 0;
  vadResets = 0;
  sttAudio: number[] = [];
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
  async stt(pcm: Int16Array): Promise<{ text: string; lang: string }> {
    this.sttAudio.push(pcm.length);
    return { text: this.sttText ?? `utterance ${this.sttAudio.length}`, lang: this.sttLang };
  }
}

type Turn = { turnId: string; text: string; lang: SpokenLang; startedAt?: number };

function setup(opts: { bargeIn?: boolean; interim?: boolean } = {}) {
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
      onPartial: (text) => partials.push(text),
    },
  });
  /** Feed `secs` of audio at probability `p`, 4 frames (128 ms) at a time, advancing the clock with it. */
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
    expect(started).toBeLessThan(before + 300); // speech began within the first frames, not at the end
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
    // the speculative STT taken at the pause was reused: one STT call in total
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
    for (let i = 0; i < 2; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME)); // 0.26 s pause
    await t.taker.vadSettled();
    for (let i = 0; i < 4; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000)); // talks on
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
    // a Latin brand name counts as mixed: such commands wait 0.8 s (accepted trade-off)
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
    await t.silence(0.4); // pause → speculation #1
    expect(t.worker.sttAudio).toHaveLength(1);
    await t.say(0.9, 0.5); // resume: speculation #1 is thrown away
    await t.silence(1.5); // pause → speculation #2, then the 1.2 s rule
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
    await t.say(0.4, 1.0); // above 0.35: still speech, no pause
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
    expect(t.turns).toEqual([]); // nothing is answered while the user is still talking
    expect(t.worker.sttAudio).toHaveLength(2); // two parts are already transcribed
    await t.silence(1.5);
    expect(t.retracted).toEqual([]);
    expect(t.barges()).toBe(0);
    expect(t.turns.map((x) => [x.turnId, x.text])).toEqual([["t1", "utterance 1 utterance 2 utterance 3"]]);
    // No audio is transcribed twice or lost: the parts add up to the speech (plus pre-roll and end silence).
    for (const n of t.worker.sttAudio) expect(n / 16000).toBeLessThan(30.5);
    const total = t.worker.sttAudio.reduce((a, b) => a + b, 0) / 16000;
    expect(total).toBeGreaterThanOrEqual(65);
    expect(total).toBeLessThan(65 + 0.3 + 1.5);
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
    t.advance(500); // they go on within 2.5 s, before any reply
    await t.say(0.9, 1.0);
    await t.silence(1.5);
    expect(t.retracted).toEqual(["t1"]);
    // the first part's text, then one transcript of the retracted tail merged with the new speech
    expect(t.turns.at(-1)!.text).toMatch(/^utterance 1 utterance \d+$/);
    expect(t.turns).toHaveLength(2);
  });

  test("a long turn whose last part has no words takes its language from the text, not from the silence", async () => {
    const t = setup();
    await loadLangStats();
    // The worker names a language even for an empty transcript (its prior, else "en").
    t.worker.stt = async (pcm: Int16Array) =>
      pcm.length > 5 * 16000 ? { text: "Привіт, як справи? Що нового сьогодні?", lang: "uk" } : { text: "", lang: "en" };
    await t.say(0.9, 29.8); // the first part closes; the user stops right after it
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
    // no request reaches the 58 s where its start would be dropped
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
    // 7 voiced frames (224 ms): long enough to take the turn back, too short to be speech.
    t.taker.feed(new Int16Array(7 * VAD_FRAME).fill(9000));
    await t.taker.settled();
    await t.silence(3);
    expect(t.retracted).toEqual(["t1"]);
    expect(t.turns).toHaveLength(2); // the turn that was taken back comes again
    expect(t.turnErrors).toEqual([]);
  });

  test("a part that fails after its turn was taken back is one turn error, not two", async () => {
    const t = setup();
    const ok = t.worker.stt.bind(t.worker);
    let failPart: (() => void) | undefined;
    let calls = 0;
    // The first part's transcription hangs and fails only after the turn was taken back.
    t.worker.stt = (pcm: Int16Array) =>
      ++calls === 1 ? new Promise((_, reject) => (failPart = () => reject(new Error("stt failed (RuntimeError)")))) : ok(pcm);
    await t.say(0.9, 35);
    for (let i = 0; i < 12; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME)); // 1.5 s of silence: the turn ends, still waiting for its first part
      t.advance(128);
      await t.taker.vadSettled();
    }
    t.advance(500);
    for (let i = 0; i < 8; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000)); // they go on: the turn is taken back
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
    expect(t.turns[0]!.text.split(" utterance").length).toBeGreaterThanOrEqual(10); // parts of 30 s, joined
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
    t.taker.addPlayback(24000 * 10); // 10 s of speech queued
    expect(t.taker.state).toBe("speaking");
    return id;
  }

  test("barge-in while speaking needs 0.45 s of sustained speech (echo guard), then cancels speech", async () => {
    const t = setup();
    await turnAndSpeak(t);
    t.advance(3000); // past the continuation window: talking now interrupts, it does not continue
    await t.say(0.9, 0.3); // a short burst, e.g. our own voice leaking into the mic
    expect(t.barges()).toBe(0);
    expect(t.taker.state).toBe("speaking");
    await t.say(0.9, 0.26);
    expect(t.barges()).toBe(1);
    expect(t.taker.state).toBe("hearing");
    expect(t.retracted).toEqual([]);
    await t.say(0.9, 0.5);
    expect(t.barges()).toBe(1); // once per utterance
  });

  test("speech within 3 s of a turn end, before its reply speaks → retract and merge the audio", async () => {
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
    expect(t.taker.beginReply(first)).toBe(false); // its reply is never spoken
    await t.silence(1.5);
    expect(t.turns).toHaveLength(2);
    const merged = t.worker.sttAudio.at(-1)!;
    // carried turn + 0.2 s gap + the continuation
    expect(merged).toBeGreaterThan(firstAudio + 3200 + 0.5 * 16000 - 1);
    expect(t.taker.beginReply(t.turns[1]!.turnId)).toBe(true);
  });

  test("a retraction before the transcript arrived emits no turn_retracted and no stale user_turn", async () => {
    const t = setup();
    // Smart Turn 0.5–0.9: the silence rule ends the turn without waiting for the transcript
    // (a ≥ 0.9 answer waits for it, to check for a mixed-language phrase)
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
    // 0.26 s of silence: the pause asks Smart Turn (0.7 → wait 0.8 s); its STT stays pending
    for (let i = 0; i < 2; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME));
    await t.taker.vadSettled();
    // the (already resolved) Smart Turn answer runs a few microtasks later
    for (let i = 0; i < 100; i++) await Promise.resolve();
    // 0.77 s more silence (1.02 s in all) ends the turn by the silence rule
    for (let i = 0; i < 6; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME));
    await t.taker.vadSettled();
    for (let i = 0; i < 100 && t.taker.state !== "thinking"; i++) await Promise.resolve();
    expect(t.taker.state).toBe("thinking");
    t.advance(500);
    t.worker.turnProb = 0.2;
    // drive frames without settled() blocking on the pending STT
    for (let i = 0; i < 4; i++) t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
    await t.taker.vadSettled(); // settled() would wait on the held STT
    expect(t.taker.state).toBe("hearing");
    release({ text: "stale", lang: "uk" });
    await t.taker.settled();
    expect(t.retracted).toEqual([]);
    expect(t.turns.map((x) => x.text)).not.toContain("stale");
    await t.silence(1.5);
    expect(t.turns).toHaveLength(1);
  });

  test("speech 3 s or more after a turn end while its reply is pending → barge_in, reply superseded", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const first = t.turns[0]!.turnId;
    expect(t.taker.state).toBe("thinking");
    t.advance(3000);
    await t.say(0.9, 0.3);
    expect(t.barges()).toBe(1);
    expect(t.retracted).toEqual([]);
    expect(t.taker.beginReply(first)).toBe(false);
  });

  test("the reply already speaks: speech within 3 s still continues the turn (echo guard 0.45 s), the reply stops", async () => {
    const t = setup();
    const id = await turnAndSpeak(t);
    await t.say(0.9, 0.3); // a short burst, e.g. our own voice leaking into the mic
    expect(t.retracted).toEqual([]);
    expect(t.taker.state).toBe("speaking");
    await t.say(0.9, 0.26);
    expect(t.retracted).toEqual([id]);
    expect(t.barges()).toBe(0); // not an interruption: the session stops the reply as part of the retraction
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
    expect(t.worker.vadCalls).toBe(vadBefore); // nothing even reached the VAD
    expect(t.turns).toHaveLength(1);
    t.taker.endReply(id);
    t.advance(10_000); // playback over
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

  test("interim on: one caption per second of speech, each of the utterance so far, before the turn", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 2.2);
    // after ~1 s and ~2 s of speech; each STT covers more audio than the one before
    expect(t.partials).toEqual(["utterance 1", "utterance 2"]);
    expect(t.worker.sttAudio[1]!).toBeGreaterThan(t.worker.sttAudio[0]!);
    expect(t.turns).toHaveLength(0);
    await t.silence(1.5);
    // the pause speculation is the 3rd STT; its words are the last caption and the turn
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
    // feed without waiting on the held STT: only VAD must settle
    for (let i = 0; i < 20; i++) {
      t.taker.feed(new Int16Array(4 * VAD_FRAME).fill(9000));
      t.advance(128);
      await t.taker.vadSettled();
    }
    expect(calls).toBe(1); // 2.5 s of speech, but the first interim is still running
    release?.();
    await t.taker.settled();
    expect(t.partials).toEqual(["utterance 1"]);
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
    t.taker.reset(); // mute: the utterance is forgotten
    release?.();
    await t.taker.settled();
    expect(t.partials).toEqual([]);
  });

  test("captions go on for as long as the user talks", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 25);
    expect(t.partials.length).toBeGreaterThanOrEqual(22); // about one per second, also past 15 s
  });

  const SEC = 16000;

  test("a caption transcribes only its open window: the work per caption stays flat however long the user talks", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 14);
    const interim = [...t.worker.sttAudio];
    expect(interim.length).toBeGreaterThanOrEqual(12); // still about one caption per second
    // No caption re-reads the whole utterance: at most the window plus the second that filled it.
    expect(Math.max(...interim)).toBeLessThanOrEqual(4.5 * SEC);
    // 14 s of speech used to cost 1 + 2 + … + 14 = 105 s of audio to transcribe.
    expect(interim.reduce((a, b) => a + b, 0)).toBeLessThan(40 * SEC);
    await t.silence(1.5);
    // The turn itself is still transcribed whole, once.
    expect(t.worker.sttAudio.length).toBe(interim.length + 1);
    expect(t.worker.sttAudio.at(-1)!).toBeGreaterThan(13.5 * SEC);
    expect(t.turns).toHaveLength(1);
  });

  test("the caption keeps the text of closed windows and adds the open one", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 6.2);
    // Windows of 1 s and 2 s, then the 3 s window is closed (3) and a new one opens (4, 5), closed again (6).
    expect(t.partials).toEqual([
      "utterance 1",
      "utterance 2",
      "utterance 3",
      "utterance 3 utterance 4",
      "utterance 3 utterance 5",
      "utterance 3 utterance 6",
    ]);
  });

  test("a full window is closed at the quietest recent frame, and the next one starts there", async () => {
    const t = setup({ interim: true });
    await t.say(0.9, 2.5);
    await t.say(0.6, 0.128); // a dip between words, still speech
    await t.say(0.9, 2.5);
    const calls = t.worker.sttAudio;
    // The third caption closes its window at the end of the dip, not at the newest audio (the
    // utterance opens the stream, so there is no audio before it to keep).
    expect(calls[2]).toBe(Math.round((2.5 * SEC) / VAD_FRAME) * VAD_FRAME + 4 * VAD_FRAME);
    // The fourth starts at the dip: it covers the speech after it only.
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
    await t.say(0.9, 1.3); // they kept talking: the turn is taken back and merged
    expect(t.retracted).toEqual(["t1"]);
    expect(t.partials.at(-1)).toBe("first part and more");
    expect(t.worker.sttAudio.slice(before).every((n) => n < 1.6 * SEC)).toBe(true);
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
    t.worker.turnProb = 0.95; // Smart Turn hears a finished phrase at the pause
    await t.say(0.9, 1.2);
    await t.silence(0.3);
    expect(t.turns).toHaveLength(1);
    const half = t.turns[0]!.turnId;
    expect(t.taker.window.fate(half)).toBe("open");
    // a fast brain: its reply to the half already speaks
    expect(t.taker.beginReply(half)).toBe(true);
    t.taker.addPlayback(24000 * 4);
    await t.silence(1.7); // the user thinks for ~2 s in all
    expect(t.taker.window.fate(half)).toBe("open");
    t.worker.turnProb = 0.2;
    await t.say(0.9, 1.5);
    expect(t.retracted).toEqual([half]);
    expect(t.kept).toEqual([]);
    expect(t.taker.window.fate(half)).toBe("retracted");
    await t.silence(1.5);
    expect(t.turns).toHaveLength(2);
    const whole = t.turns[1]!.turnId;
    // the merged turn is transcribed from the first half's audio + the rest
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
    await t.silence(2.5);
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
    await t.silence(2.6);
    await t.say(0.9, 0.13); // a click just before the window ends
    t.advance(500); // the window is over while the blip is still being heard
    t.taker.tick();
    expect(t.taker.window.fate(id)).toBe("open");
    await t.silence(0.5); // the blip is dropped
    expect(t.taker.window.fate(id)).toBe("kept");
    expect(t.retracted).toEqual([]);
  });

  test("speech after the window does not continue the turn: kept, then a new turn", async () => {
    const t = setup();
    t.worker.turnProb = 0.95;
    await t.say(0.9, 0.6);
    await t.silence(0.3);
    const id = t.turns[0]!.turnId;
    t.taker.endReply(id); // its (short) reply was said already
    await t.silence(3.1);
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
