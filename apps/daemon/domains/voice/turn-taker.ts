/**
 * Turn-taking (spec voice-in-app-v1, "Architecture"). Pure logic: no sockets, no timers.
 *
 * Mic PCM goes in; the worker returns one Silero probability per 512-sample frame and this class walks those
 * frames in order. Every speech timing (pause, end-of-turn silence, minimum speech, barge-in sustain, the caps)
 * is measured in AUDIO time — samples consumed / 16 kHz — so a test that feeds the same frames gets the same
 * turns. Wall-clock questions (is the Engine speaking now, did the last turn end less than 3 s ago) use the
 * injected `now()`. Constants come from the spike (spikes/voice/local/pipeline.py on spike/voice-stack), tuned
 * on the owner's live runs.
 */
import { MIC_SAMPLE_RATE, SPEECH_SAMPLE_RATE, SpokenLang } from "@agentic/voice-wire";
import { identifyLang } from "./text.js";
import { ContinuationWindow } from "./continuation.js";
import { VoiceWorkerError, type VoiceWorker } from "./worker-host.js";

export const VAD_FRAME = 512; // Silero's frame: 32 ms at 16 kHz

export const TURN = {
  START_PROB: 0.5, // hysteresis: speech starts above this…
  STAY_PROB: 0.35, // …and continues while above this
  PAUSE_S: 0.2, // silence that triggers speculative STT + Smart Turn
  MIN_SPEECH_S: 0.25, // shorter speech is a blip and is dropped
  BLIP_END_S: 0.45, // silence after which a blip is dropped (the spike's default end silence)
  TURN_DONE: 0.9, // Smart Turn ≥ this ends the turn at once
  UNSURE_PROB: 0.5, // Smart Turn in [0.5, 0.9) …
  UNSURE_SILENCE_S: 0.8, // … ends after this much silence
  DOUBT_SILENCE_S: 1.2, // Smart Turn < 0.5, or no answer yet
  BARGE_MIN_S: 0.2, // sustained speech that continues a pending turn (nothing is playing)
  // While the Engine audibly speaks, leftover echo (WKWebView echo cancellation is unproven) must not cut it
  // off or continue a turn: a real interruption or continuation needs this much sustained speech.
  BARGE_SPEAKING_MIN_S: 0.45,
  CONTINUE_MS: 3000, // speech this soon after a turn ended continues it, even over its reply (continuation.ts)
  // A long turn stays one turn: every PART_S of it is transcribed on its own while the user goes
  // on (STT requests are capped, see MAX_REQUEST_S), and the texts are joined when the turn ends.
  PART_S: 30,
  MAX_TURN_S: 300, // force-end a turn (a VAD stuck on noise must not hold a turn open for ever)
  PREROLL_S: 0.3, // audio kept before the detected speech start
  MERGE_GAP_S: 0.2, // silence inserted between a retracted turn and its continuation
  REPLY_WAIT_MS: 60_000, // a turn whose reply never came stops counting as busy
  MAX_REQUEST_S: 58, // the worker's per-request audio cap is 60 s
  // Interim transcripts (captions only): one STT after every this much new speech, never two at once (the
  // pause speculation still runs). Each one transcribes only the open caption window, not the utterance so
  // far: once the window is CAPTION_WINDOW_S long it is closed at the quietest frame of its last CAPTION_CUT_S
  // (most likely a gap between words), its text is kept, and the next window starts there. So a caption costs
  // a few seconds of audio however long the user talks. The turn itself is transcribed once more at its end
  // (in parts of PART_S when it is longer than that).
  INTERIM_S: 1.0,
  CAPTION_WINDOW_S: 3,
  CAPTION_CUT_S: 1,
} as const;

export type TakerState = "listening" | "hearing" | "thinking" | "speaking";

export interface TurnTakerEvents {
  onState(state: TakerState): void;
  /** `startedAt`: when the user began this turn (wall clock; a merged turn: its first part). */
  onUserTurn(turn: { turnId: string; text: string; lang: SpokenLang; startedAt: number }): void;
  /** A turn already announced with onUserTurn was taken back; a merged turn follows. */
  onRetract(turnId: string): void;
  /** The turn's continuation window passed without the user going on: it is final. */
  onTurnKept?(turnId: string): void;
  /** The user talked over the Engine: stop speech now. */
  onBargeIn(): void;
  onError(code: string, message: string): void;
  /** A non-fatal problem with one turn (e.g. one STT request failed); the session goes on. */
  onTurnError?(code: string, message: string): void;
  /** Captions: what the user has said so far in the utterance still going on. Display only; the finished
   *  turn still comes as onUserTurn. Called only with `interim` on, or at a pause. */
  onPartial?(text: string): void;
}

export type TurnWorker = Pick<VoiceWorker, "vad" | "vadReset" | "turn" | "stt">;

export interface TurnTakerOptions {
  worker: TurnWorker;
  events: TurnTakerEvents;
  /** Wall clock in ms. */
  now?: () => number;
  /** false: mic input is ignored while the Engine speaks (fallback when echo cancellation fails). */
  bargeIn?: boolean;
  newId?: () => string;
  /** Language hint for STT ("" = none). */
  prior?: () => string;
  /** The language of a transcript whose STT named none (default: identifyLang, no conversation). */
  langOf?: (text: string) => SpokenLang;
  /** Interim STT for captions (onPartial). Off by default: it adds STT requests, one at a time in the worker. */
  interim?: boolean;
}

type TurnRecord = {
  id: string;
  audio: Int16Array;
  endedAt: number;
  /** When the user began speaking this turn (wall clock). */
  startedAt: number;
  emitted: boolean;
  retracted: boolean;
  superseded: boolean;
  replying: boolean;
  done: boolean;
  /** Ended by the MAX_TURN_S cap while the user was still talking: never retracted or barged. */
  forced: boolean;
  /** The texts of the parts transcribed before `audio` (a turn longer than PART_S), in order. */
  parts: Promise<string>[];
  /** What it was heard as, once STT answered. */
  text?: string;
};

type Speculation = { audio: Int16Array; stt: Promise<{ text: string; lang: string }> };

/** Mic samples indexed by absolute sample number, trimmed as frames are consumed. */
class AudioLog {
  private chunks: { start: number; pcm: Int16Array }[] = [];
  end = 0;

  append(pcm: Int16Array): void {
    this.chunks.push({ start: this.end, pcm });
    this.end += pcm.length;
  }

  slice(from: number, to: number): Int16Array {
    const a = Math.max(from, this.chunks[0]?.start ?? this.end);
    const b = Math.min(to, this.end);
    const out = new Int16Array(Math.max(0, b - a));
    for (const c of this.chunks) {
      const s = Math.max(a, c.start);
      const e = Math.min(b, c.start + c.pcm.length);
      if (e > s) out.set(c.pcm.subarray(s - c.start, e - c.start), s - a);
    }
    return out;
  }

  trimBefore(sample: number): void {
    while (this.chunks.length > 0) {
      const c = this.chunks[0]!;
      if (c.start + c.pcm.length > sample) break;
      this.chunks.shift();
    }
  }

  clear(): void {
    this.chunks = [];
  }
}

const sec = (samples: number) => samples / MIC_SAMPLE_RATE;
const MAX_TURN_RECORDS = 32;

export class TurnTaker {
  private readonly worker: TurnWorker;
  private readonly events: TurnTakerEvents;
  private readonly now: () => number;
  private readonly bargeIn: boolean;
  private readonly newId: () => string;
  private readonly prior: () => string;
  private readonly langOf: (text: string) => SpokenLang;
  private readonly interim: boolean;
  readonly window: ContinuationWindow;

  private readonly audio = new AudioLog();
  /** First sample of the frame stream since the last reset. */
  private base = 0;
  private frames = 0;
  private lastFrameEnd = 0;
  /** Bumped on reset/dispose: VAD and Smart Turn answers from before are ignored. */
  private gen = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly inflight = new Set<Promise<unknown>>();
  private disposed = false;

  private inSpeech = false;
  private speechStart = 0;
  private speechStartWall = 0;
  private lastVoiceEnd = 0;
  private paused = false;
  private barged = false;
  private endSilence: number = TURN.DOUBT_SILENCE_S;
  private spec: Speculation | undefined;
  /** Audio of a retracted turn, merged into the next one. */
  private carry: Int16Array | undefined;
  /** When the carried (retracted) turn began: a merged turn keeps its start. */
  private carryStartedAt = 0;
  /** What the carried turn was heard as, if its STT had answered: the start of the caption. */
  private carryText = "";
  /** Where the part of the utterance not transcribed yet starts (sample). */
  private partFrom = 0;
  /** The texts of the parts closed before it, in order, and those that have answered, joined. */
  private parts: Promise<string>[] = [];
  private partsText = "";
  /** When a turn with closed parts began (its carry is used up by the first part). */
  private partsStartedAt: number | undefined;
  /** Bumped whenever an utterance starts or ends: a late interim answer from before is dropped. */
  private utterance = 0;
  /** Speech end (sample) the last interim STT covered; the utterance start until the first one. */
  private interimAt = 0;
  private interimBusy = false;
  /** Where the open caption window starts (sample) and the text of the windows closed before it. */
  private captionFrom = 0;
  private captionDone = "";
  /** VAD probabilities of the last CAPTION_CUT_S, to close a caption window at a quiet frame. */
  private recentFrames: { end: number; p: number }[] = [];

  private current: TurnRecord | undefined;
  private readonly turns = new Map<string, TurnRecord>();
  private speakingUntil = 0;
  private lastState: TakerState = "listening";

  constructor(opts: TurnTakerOptions) {
    this.worker = opts.worker;
    this.events = opts.events;
    this.now = opts.now ?? Date.now;
    this.bargeIn = opts.bargeIn ?? true;
    this.newId = opts.newId ?? (() => crypto.randomUUID());
    this.prior = opts.prior ?? (() => "");
    this.langOf = opts.langOf ?? ((text) => identifyLang(text));
    this.interim = opts.interim ?? false;
    this.window = new ContinuationWindow(TURN.CONTINUE_MS, (id) => this.events.onTurnKept?.(id));
  }

  get state(): TakerState {
    return this.lastState;
  }

  /** Feed mic PCM16 at 16 kHz. VAD requests go out in order and their answers are walked in order. */
  feed(pcm: Int16Array): void {
    if (this.disposed || pcm.length === 0) return;
    if (!this.bargeIn && this.isSpeaking()) {
      // Barge-in off: the mic is deaf while the Engine talks, so its own echo cannot start a turn.
      if (this.inSpeech) {
        this.clearSpeech();
        this.dropCarry();
        this.emitState();
      }
      this.window.due(this.now(), undefined); // a continuation cannot be heard now
      return;
    }
    this.audio.append(pcm);
    const gen = this.gen;
    const req = this.worker.vad(pcm);
    req.catch(() => undefined); // handled in order below; avoids an unhandled rejection meanwhile
    this.chain = this.chain.then(async () => {
      let probs: number[];
      try {
        probs = await req;
      } catch (err) {
        if (gen === this.gen && !this.disposed) this.fail(err, "vad_failed");
        return;
      }
      if (gen !== this.gen || this.disposed) return;
      for (const p of probs) {
        if (this.base + (this.frames + 1) * VAD_FRAME > this.audio.end) break; // more probs than audio: ignore
        this.onFrame(p);
      }
      this.audio.trimBefore((this.inSpeech ? Math.min(this.partFrom, this.captionFrom) : this.lastFrameEnd - this.prerollSamples()));
      this.tick();
    });
  }

  /** Mute / stop: forget the utterance in progress and the VAD state. A pending reply is kept. */
  reset(): void {
    if (this.disposed) return;
    this.gen++;
    this.audio.clear();
    this.base = this.audio.end;
    this.frames = 0;
    this.lastFrameEnd = this.base;
    this.clearSpeech();
    this.dropCarry();
    this.window.keep(); // muted: the user cannot go on with it
    this.track(this.worker.vadReset().catch((err: unknown) => this.fail(err, "vad_failed")));
    this.emitState();
  }

  /** The overlay is about to speak the reply of `turnId`. false: unknown, retracted or superseded. */
  beginReply(turnId: string): boolean {
    const rec = this.turns.get(turnId);
    if (!rec || !rec.emitted || rec.retracted || rec.superseded || rec.done) return false;
    rec.replying = true;
    this.emitState();
    return true;
  }

  /** All speech for `turnId` was sent (or it was cancelled). */
  endReply(turnId: string): void {
    const rec = this.turns.get(turnId);
    if (!rec) return;
    rec.replying = false;
    rec.done = true;
    if (this.current === rec) this.current = undefined;
    this.emitState();
  }

  /** `samples` of 24 kHz speech were sent to the overlay. Returns the new speaking-until (ms). */
  addPlayback(samples: number): number {
    this.speakingUntil = Math.max(this.now(), this.speakingUntil) + (samples / SPEECH_SAMPLE_RATE) * 1000;
    this.emitState();
    return this.speakingUntil;
  }

  /** Playback was flushed (barge-in or the overlay stopped it). */
  stopPlayback(): void {
    this.speakingUntil = 0;
    this.emitState();
  }

  get playbackEndsAt(): number {
    return this.speakingUntil;
  }

  /** Re-evaluate wall-clock state (the session calls this when playback should be over). */
  tick(): void {
    this.window.due(this.now(), this.inSpeech && !this.barged ? this.speechStartWall : undefined);
    this.emitState();
  }

  /** Resolves when every queued VAD answer and every Smart Turn / STT callback has run (tests). */
  async settled(): Promise<void> {
    for (;;) {
      const chain = this.chain;
      await chain;
      await Promise.allSettled([...this.inflight]);
      if (chain === this.chain && this.inflight.size === 0) return;
    }
  }

  /** Resolves when every queued VAD answer was walked (not waiting on STT / Smart Turn). */
  async vadSettled(): Promise<void> {
    for (let chain = this.chain; ; chain = this.chain) {
      await chain;
      if (chain === this.chain) return;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.utterance++;
    this.gen++;
    this.audio.clear();
    this.spec = undefined;
    this.dropCarry();
    this.current = undefined;
    this.turns.clear();
  }

  // ── frame walk ───────────────────────────────────────────────────────

  private onFrame(p: number): void {
    const start = this.base + this.frames * VAD_FRAME;
    this.frames++;
    const end = start + VAD_FRAME;
    this.lastFrameEnd = end;
    const voiced = p > (this.inSpeech ? TURN.STAY_PROB : TURN.START_PROB);
    this.recentFrames.push({ end, p });
    while (this.recentFrames[0]!.end <= end - TURN.CAPTION_CUT_S * MIC_SAMPLE_RATE) this.recentFrames.shift();

    if (voiced) {
      this.lastVoiceEnd = end;
      if (!this.inSpeech) {
        this.inSpeech = true;
        this.speechStart = start;
        this.speechStartWall = this.now();
        this.utterance++;
        this.interimAt = start;
        this.partFrom = start - this.prerollSamples();
        this.captionFrom = start - this.prerollSamples();
        this.captionDone = "";
        this.paused = false;
        this.barged = false;
        this.endSilence = TURN.DOUBT_SILENCE_S;
      } else if (this.paused) {
        // They kept talking: throw the speculation away.
        this.paused = false;
        this.spec = undefined;
        this.endSilence = TURN.DOUBT_SILENCE_S;
      }
      this.checkBarge();
      if (this.inSpeech && sec(end - this.speechStart) >= TURN.MAX_TURN_S) {
        this.endTurn(true);
        return;
      }
      // A carried (retracted) turn is transcribed with the first part: it counts towards its length.
      const carried = this.carry ? this.carry.length + Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE) : 0;
      if (this.inSpeech && sec(carried + end - this.partFrom) >= TURN.PART_S) this.closePart(end);
      this.maybeInterim(end);
      return;
    }
    if (!this.inSpeech) return;

    const silence = sec(end - this.lastVoiceEnd);
    const spoken = sec(this.lastVoiceEnd - this.speechStart);
    if (spoken < TURN.MIN_SPEECH_S) {
      if (silence >= TURN.BLIP_END_S) this.drop();
      return;
    }
    if (sec(end - this.speechStart) >= TURN.MAX_TURN_S) {
      this.endTurn(true);
      return;
    }
    if (!this.paused && silence >= TURN.PAUSE_S) {
      this.paused = true;
      this.speculate(end);
    }
    if (this.paused && silence >= this.endSilence) this.endTurn();
  }

  private speculate(end: number): void {
    const audio = this.withCarry(this.audio.slice(this.partFrom, end));
    const stt = this.worker.stt(audio, this.prior());
    stt.catch(() => undefined); // consumed by endTurn if the speculation survives
    const spec: Speculation = { audio, stt };
    this.spec = spec;
    const gen = this.gen;
    if (this.events.onPartial) {
      const utterance = this.utterance;
      stt.then(
        (r) => {
          // Still the same utterance and still paused on this speculation: its words are the caption.
          if (gen !== this.gen || this.disposed || this.utterance !== utterance || this.spec !== spec) return;
          this.emitPartial(joinText(this.partsText, r.text.trim()));
        },
        () => undefined, // endTurn reports a failed transcription
      );
    }
    this.track(
      this.worker.turn(audio).then(
        (prob) => {
          if (gen !== this.gen || this.disposed || this.spec !== spec || !this.paused) return;
          if (prob >= TURN.TURN_DONE) {
            // Smart Turn was trained on single-language speech and cuts code-switched phrases ("Okay, і ще
            // одне, …") at a pause. When the speculative transcript mixes scripts, trust the silence rule.
            // tracked, so settled() also waits for this deferred end (slow real STT)
            this.track(spec.stt.then(
              (r) => {
                if (gen !== this.gen || this.disposed || this.spec !== spec || !this.paused) return;
                if (isMixedScript(r.text)) {
                  this.endSilence = TURN.UNSURE_SILENCE_S;
                  if (sec(this.lastFrameEnd - this.lastVoiceEnd) >= this.endSilence) this.endTurn();
                } else {
                  this.endTurn();
                }
                this.emitState();
              },
              () => {
                if (gen !== this.gen || this.disposed || this.spec !== spec || !this.paused) return;
                this.endTurn(); // the transcription failed: endTurn reports it
                this.emitState();
              },
            ));
          } else {
            this.endSilence = prob >= TURN.UNSURE_PROB ? TURN.UNSURE_SILENCE_S : TURN.DOUBT_SILENCE_S;
            if (sec(this.lastFrameEnd - this.lastVoiceEnd) >= this.endSilence) this.endTurn();
          }
          this.emitState();
        },
        () => undefined, // no Smart Turn answer: the 1.2 s silence rule ends the turn
      ),
    );
  }

  private checkBarge(): void {
    if (this.barged || !this.inSpeech) return;
    const spoken = sec(this.lastVoiceEnd - this.speechStart);
    if (spoken < TURN.BARGE_MIN_S) return;
    if (this.isSpeaking() && spoken < TURN.BARGE_SPEAKING_MIN_S) return; // could be our own echo
    const back = this.turns.get(this.window.continued(this.speechStartWall) ?? "");
    if (back) {
      // Ended too early: they are still talking (its reply may speak already). Take it back, merge its audio.
      this.barged = true;
      back.retracted = true;
      if (back.replying) this.speakingUntil = 0;
      back.replying = false;
      this.carry = back.audio;
      this.carryStartedAt = back.startedAt;
      this.carryText = back.text ?? "";
      // Its earlier parts are already transcribed: they stay the start of the merged turn.
      this.parts = back.parts;
      if (back.parts.length > 0) this.partsStartedAt = back.startedAt;
      if (this.current === back) this.current = undefined;
      if (back.emitted) this.events.onRetract(back.id);
      return;
    }
    if (!this.isBusy()) return;
    const cur = this.current;
    // A monologue cut by the MAX_TURN_S cap goes on: the next segment is a new turn, not an interruption.
    if (cur?.forced && !this.isSpeaking()) return;
    this.barged = true;
    if (cur) cur.superseded = true;
    this.current = undefined;
    this.speakingUntil = 0;
    this.events.onBargeIn();
  }

  private drop(): void {
    if (this.carry || this.parts.length > 0) {
      // A blip after a retraction: still answer the retracted turn (its audio may be in a closed part).
      this.endTurn();
      return;
    }
    this.clearSpeech();
  }

  /** The user has talked for PART_S without a turn end: transcribe that part now, cut at the quietest of its
   *  last frames (most likely a gap between words), and keep listening. It ends as one turn, whenever they stop. */
  private closePart(end: number): void {
    const cut = this.quietFrameEnd(this.partFrom, end);
    const audio = this.withCarry(this.audio.slice(this.partFrom, cut));
    this.partsStartedAt ??= this.carry ? Math.min(this.carryStartedAt, this.speechStartWall) : this.speechStartWall;
    this.carry = undefined; // merged into this part
    const utterance = this.utterance;
    const text = this.worker.stt(audio, this.prior()).then((r) => {
      const t = r.text.trim();
      if (this.utterance === utterance) this.partsText = joinText(this.partsText, t);
      return t;
    });
    text.catch(() => undefined); // endTurn reports a failed transcription
    this.parts.push(text);
    this.partFrom = cut;
    this.spec = undefined;
  }

  private endTurn(forced = false): void {
    const audio = this.withCarry(this.audio.slice(this.partFrom, this.lastFrameEnd));
    const parts = this.parts;
    let stt = this.spec?.stt; // no voiced audio since the pause: reuse the speculative STT
    if (!stt) {
      stt = this.worker.stt(audio, this.prior());
    }
    const rec: TurnRecord = {
      id: this.newId(),
      audio,
      endedAt: this.now(),
      startedAt: this.partsStartedAt ?? (this.carry ? Math.min(this.carryStartedAt, this.speechStartWall) : this.speechStartWall),
      emitted: false,
      retracted: false,
      superseded: false,
      replying: false,
      done: false,
      forced,
      parts,
    };
    this.turns.set(rec.id, rec);
    this.window.ended(rec.id, rec.endedAt, forced); // a capped turn is never taken back
    if (this.turns.size > MAX_TURN_RECORDS) {
      const oldest = this.turns.keys().next().value;
      if (oldest !== undefined) this.turns.delete(oldest);
    }
    this.current = rec;
    this.dropCarry();
    this.clearSpeech();
    this.track(
      Promise.all([Promise.all(parts), stt]).then(
        ([head, r]) => {
          if (this.disposed || rec.retracted) return;
          const text = joinText(...head, r.text.trim());
          rec.text = text;
          if (!text) {
            if (this.current === rec) this.current = undefined;
            this.window.keep(rec.id); // nothing heard: speech after it is a new turn
            this.emitState();
            return;
          }
          rec.emitted = true;
          // An STT without language id answers with no language: the transcript tells it. The same when the last
          // part had no words (the user stopped right after a part closed): silence's language says nothing.
          const parsed = SpokenLang.safeParse(r.text.trim() === "" ? "" : r.lang);
          const lang = parsed.success ? parsed.data : this.langOf(text);
          this.events.onUserTurn({ turnId: rec.id, text, lang, startedAt: rec.startedAt });
        },
        (err: unknown) => {
          if (this.disposed || rec.retracted) return; // a retracted turn's parts fail the merged turn
          if (this.current === rec) this.current = undefined;
          this.window.keep(rec.id);
          if (isFatal(err)) this.fail(err, "stt_failed");
          // One failed transcription drops that turn only; the session keeps listening.
          else this.events.onTurnError?.("stt_failed", err instanceof Error ? err.message : String(err));
          this.emitState();
        },
      ),
    );
  }

  // ── helpers ──────────────────────────────────────────────────────────

  /** One interim STT of the open caption window, when enough new speech came and none is running. */
  private maybeInterim(end: number): void {
    if (!this.interim || !this.events.onPartial || this.interimBusy || this.paused) return;
    if (sec(end - this.interimAt) < TURN.INTERIM_S) return;
    this.interimAt = end;
    this.interimBusy = true;
    const gen = this.gen;
    const utterance = this.utterance;
    const from = this.captionFrom;
    // A full window is closed: transcribed up to a quiet frame, for the last time.
    const close = sec(end - from) >= TURN.CAPTION_WINDOW_S;
    const to = close ? this.quietFrameEnd(from, end) : end;
    this.track(
      this.worker.stt(this.audio.slice(from, to), this.prior()).then(
        (r) => {
          this.interimBusy = false;
          if (gen !== this.gen || this.disposed || this.utterance !== utterance || !this.inSpeech) return;
          const text = r.text.trim();
          if (close) {
            this.captionDone = joinText(this.captionDone, text);
            this.captionFrom = to;
          }
          this.emitPartial(joinText(this.carryText, this.captionDone, close ? "" : text));
        },
        () => {
          this.interimBusy = false; // a caption is best effort: the final STT reports real failures
        },
      ),
    );
  }

  /** The end of the quietest of the last frames (the latest of equals), inside the open window. */
  private quietFrameEnd(from: number, end: number): number {
    let best = end;
    let lowest = Infinity;
    for (const f of this.recentFrames) {
      if (f.end <= from || f.end > end) continue;
      if (f.p <= lowest) {
        lowest = f.p;
        best = f.end;
      }
    }
    return best;
  }

  private emitPartial(text: string): void {
    const t = text.trim();
    if (t) this.events.onPartial?.(t);
  }

  private clearSpeech(): void {
    if (this.inSpeech) this.utterance++;
    this.inSpeech = false;
    this.paused = false;
    this.barged = false;
    this.spec = undefined;
    this.endSilence = TURN.DOUBT_SILENCE_S;
    this.parts = [];
    this.partsText = "";
    this.partsStartedAt = undefined;
  }

  private dropCarry(): void {
    this.carry = undefined;
    this.carryText = "";
  }

  private withCarry(audio: Int16Array): Int16Array {
    if (!this.carry) return audio;
    const gap = Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE);
    const out = new Int16Array(this.carry.length + gap + audio.length);
    out.set(this.carry, 0);
    out.set(audio, this.carry.length + gap);
    // The worker refuses requests over 60 s of audio: keep the most recent part.
    const max = TURN.MAX_REQUEST_S * MIC_SAMPLE_RATE;
    return out.length > max ? out.slice(out.length - max) : out;
  }

  private prerollSamples(): number {
    return Math.round(TURN.PREROLL_S * MIC_SAMPLE_RATE);
  }

  private isSpeaking(): boolean {
    return this.now() < this.speakingUntil || (this.current?.replying ?? false);
  }

  private isPending(): boolean {
    const cur = this.current;
    return !!cur && !cur.done && this.now() - cur.endedAt < TURN.REPLY_WAIT_MS;
  }

  private isBusy(): boolean {
    return this.isSpeaking() || this.isPending();
  }

  private computeState(): TakerState {
    if (this.isSpeaking()) return "speaking";
    if (this.inSpeech) return "hearing";
    if (this.isPending()) return "thinking";
    return "listening";
  }

  private emitState(): void {
    if (this.disposed) return;
    const s = this.computeState();
    if (s === this.lastState) return;
    this.lastState = s;
    this.events.onState(s);
  }

  private fail(err: unknown, fallback: string): void {
    const code = isFatal(err) ? err.code : fallback;
    this.events.onError(code, err instanceof Error ? err.message : String(err));
  }

  private track(p: Promise<unknown>): void {
    const t = p.finally(() => this.inflight.delete(t));
    this.inflight.add(t);
  }
}

/** The non-empty parts, one space between them. */
function joinText(...parts: string[]): string {
  return parts.filter((p) => p !== "").join(" ");
}

/** The worker itself is gone: the session cannot go on. */
function isFatal(err: unknown): err is VoiceWorkerError {
  return (
    err instanceof VoiceWorkerError &&
    (err.code === "worker_crashed" || err.code === "worker_stopped" || err.code === "worker_unavailable")
  );
}

/** Latin and Cyrillic words in one phrase: code-switched speech (e.g. Ukrainian with English). */
export function isMixedScript(text: string): boolean {
  return /\p{Script=Latin}{2,}/u.test(text) && /\p{Script=Cyrillic}{2,}/u.test(text);
}
