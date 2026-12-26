import { TurnRecords, withoutSpeech, type TurnRecord } from "./turn-records.js";
import { interruptionBy } from "./interruption.js";
import { TURN } from "./turn-timing.js";
import type { SpokenTurn } from "./spoken-turn.js";
import { Aside } from "./aside.js";
import type { KnownVoice, Whose } from "./known-voice.js";
import { SpeechPrints, voiceOfPhrase, WINDOW_SAMPLES, type PhraseVoice } from "./phrase-voice.js";
import { WhoseTurn, type GoesOn } from "./whose-turn.js";
import { MIC_SAMPLE_RATE, SPEECH_SAMPLE_RATE, SpokenLang } from "@agentic/voice-wire";
import { identifyLang, joinText } from "./text.js";
import { AudioLog, joinedAfterGap } from "./audio-log.js";
import { RecentVoice } from "./recent-voice.js";
import { ContinuationWindow } from "./continuation.js";
import { Aloud, type Accepts, type ShortWordsEvents } from "./short-words.js";
import { LiveWords } from "./live-words.js";
import { VoiceWorkerError, type VoiceWorker } from "./worker-host.js";

export const VAD_FRAME = 512;

export type TakerState = "listening" | "hearing" | "thinking" | "speaking";

export interface TurnTakerEvents extends Partial<ShortWordsEvents> {
  onState(state: TakerState): void;
  onUserTurn(turn: SpokenTurn, voice: PhraseVoice): void;
  onOtherVoice?(turn: SpokenTurn, voice: PhraseVoice): void;
  onSkipped?(turn: SpokenTurn): void;
  onRetract(turnId: string): void;
  onTurnKept?(turnId: string): void;
  onBargeIn(): void;
  onError(code: string, message: string): void;
  onTurnError?(code: string, message: string): void;
  onPartial?(text: string, draft: number): void;
}

export type TurnWorker = Pick<VoiceWorker, "vad" | "vadReset" | "turn" | "stt" | "sendsAudioAway"> & Partial<Pick<VoiceWorker, "voices">>;

export interface TurnTakerOptions {
  worker: TurnWorker;
  events: TurnTakerEvents;
  now?: () => number;
  bargeIn?: boolean;
  newId?: () => string;
  prior?: () => string;
  langOf?: (text: string) => SpokenLang;
  interim?: boolean;
  known?: Pick<KnownVoice, "state" | "whose">;
}

type Speculation = { audio: Int16Array; stt: ReturnType<TurnWorker["stt"]> | undefined; voice: PhraseVoice };

const sec = (samples: number) => samples / MIC_SAMPLE_RATE;

export class TurnTaker {
  private readonly worker: TurnWorker;
  private readonly events: TurnTakerEvents;
  private readonly now: () => number;
  private readonly bargeIn: boolean;
  private readonly newId: () => string;
  private readonly prior: () => string;
  private readonly langOf: (text: string) => SpokenLang;
  readonly window: ContinuationWindow;

  private readonly audio = new AudioLog();
  private base = 0;
  private frames = 0;
  private lastFrameEnd = 0;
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
  private beganBusy = false;
  private endSilence: number = TURN.DOUBT_SILENCE_S;
  private spec: Speculation | undefined;
  private carry: { audio: Int16Array; startedAt: number; accepts: Accepts | undefined; emitted: boolean } | undefined;
  private partFrom = 0;
  private parts: Promise<string>[] = [];
  private partsStartedAt: number | undefined;
  private voices: readonly PhraseVoice[] = [];
  private readonly prints: SpeechPrints;
  private goesOn: GoesOn | undefined;
  private readonly live: LiveWords;
  private readonly recent = new RecentVoice(TURN.CAPTION_CUT_S * MIC_SAMPLE_RATE);

  private current: TurnRecord | undefined;
  private readonly turns = new TurnRecords();
  private readonly whose: WhoseTurn;
  private readonly aside = new Aside(() => this.inSpeech, (turn) => this.events.onSkipped?.(turn));
  private speakingUntil = 0;
  private replyUntil = 0;
  private readonly aloud = new Aloud();
  private lastState: TakerState = "listening";

  constructor(opts: TurnTakerOptions) {
    this.worker = opts.worker;
    this.events = opts.events;
    this.now = opts.now ?? Date.now;
    this.bargeIn = opts.bargeIn ?? true;
    this.newId = opts.newId ?? (() => crypto.randomUUID());
    this.prior = opts.prior ?? (() => "");
    this.langOf = opts.langOf ?? ((text) => identifyLang(text));
    this.live = new LiveWords({
      interim: () => opts.interim === true && this.worker.sendsAudioAway !== true && !this.paused,
      listen: (from, to, lang) => this.worker.stt(this.audio.slice(from, to), this.prior(), { caption: true, ...(lang ? { lang } : {}) }),
      quietEnd: (from, end) => this.recent.quietEnd(from, end),
      prior: this.prior,
      langOf: this.langOf,
      onPartial: this.events.onPartial && ((text, draft) => this.events.onPartial?.(text, draft)),
    });
    this.whose = new WhoseTurn(opts.known, (rec, whose, from) => this.place(rec, whose, from));
    this.prints = new SpeechPrints((from, end) => this.audio.slice(from, end), this.worker.voices && ((pcm) => this.worker.voices!(pcm)));
    this.window = new ContinuationWindow(TURN.CONTINUE_MS, (id) => this.events.onTurnKept?.(id));
  }

  get state(): TakerState {
    return this.lastState;
  }

  feed(pcm: Int16Array): void {
    if (this.disposed || pcm.length === 0) return;
    if (!this.bargeIn && this.isSpeaking()) {
      if (this.inSpeech) {
        this.clearSpeech();
        this.emitState();
      }
      this.window.due(this.now(), undefined);
      return;
    }
    this.audio.append(pcm);
    const gen = this.gen;
    const req = this.worker.vad(pcm);
    req.catch(() => undefined);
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
        if (this.base + (this.frames + 1) * VAD_FRAME > this.audio.end) break;
        this.onFrame(p);
      }
      this.audio.trimBefore((this.inSpeech ? Math.min(this.partFrom, this.live.from, this.lastVoiceEnd - WINDOW_SAMPLES) : this.lastFrameEnd - this.prerollSamples()));
      this.tick();
    });
  }

  reset(): void {
    if (this.disposed) return;
    this.gen++;
    this.audio.clear();
    this.base = this.audio.end;
    this.frames = 0;
    this.lastFrameEnd = this.base;
    this.clearSpeech();
    this.window.keep();
    this.track(this.worker.vadReset().catch((err: unknown) => this.fail(err, "vad_failed")));
    this.emitState();
  }

  openTurn(id: string, startedAt = this.now()): void {
    const rec = { ...withoutSpeech(id, this.now()), startedAt, forced: false };
    this.turns.set(id, rec);
    if (!this.inSpeech && !this.isBusy()) this.current = rec;
  }

  takeAside(turnId: string): boolean {
    return this.aside.take(turnId) !== undefined;
  }

  whoSpeaks(): { startedAt: number; voice: PhraseVoice } | undefined {
    if (!this.inSpeech) return undefined;
    return { startedAt: this.phraseStartedAt, voice: voiceOfPhrase([...this.voices, this.spec?.voice ?? this.prints.upTo(this.lastVoiceEnd)]) };
  }

  openAside(turnId: string, aheadOf = Infinity): boolean {
    const comesFirst = [this.whose.undecided, this.current].some((turn) => this.waitsForReply(turn) && turn.startedAt < aheadOf);
    const answering = comesFirst || this.current?.replying || this.now() < Math.min(this.replyUntil, this.speakingUntil);
    const free = !(this.inSpeech && this.phraseStartedAt < aheadOf) && !answering;
    if (free) {
      if (this.isSpeaking()) this.interrupt(undefined);
      this.openTurn(turnId, 0);
      this.current = this.turns.get(turnId);
    }
    this.emitState();
    return free;
  }

  skip(turn: SpokenTurn): void {
    this.aside.skip(turn);
    this.emitState();
  }

  beginReply(turnId: string): boolean {
    const rec = this.turns.get(turnId);
    if (!rec || !rec.emitted || rec.retracted || rec.superseded || rec.done) return false;
    rec.replying = true;
    this.emitState();
    return true;
  }

  endReply(turnId: string): void {
    const rec = this.turns.get(turnId);
    if (!rec) return;
    rec.replying = false;
    rec.done = true;
    if (this.current === rec) this.current = undefined;
    this.emitState();
  }

  addPlayback(samples: number): number {
    this.aloud.until = this.speakingUntil = Math.max(this.now(), this.speakingUntil) + (samples / SPEECH_SAMPLE_RATE) * 1000;
    if (this.current?.replying) this.replyUntil = this.speakingUntil;
    this.emitState();
    return this.speakingUntil;
  }

  stopPlayback(): void {
    this.speakingUntil = 0;
    this.aloud.stopped(this.now());
    this.emitState();
  }

  get playbackEndsAt(): number {
    return this.speakingUntil;
  }

  tick(): void {
    this.window.due(this.now(), this.inSpeech && !this.barged ? this.speechStartWall : undefined);
    this.emitState();
  }

  async settled(): Promise<void> {
    for (;;) {
      const chain = this.chain;
      await chain;
      await Promise.allSettled([...this.inflight]);
      if (chain === this.chain && this.inflight.size === 0) return;
    }
  }

  async vadSettled(): Promise<void> {
    for (let chain = this.chain; ; chain = this.chain) {
      await chain;
      if (chain === this.chain) return;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.live.over();
    this.gen++;
    this.audio.clear();
    this.spec = undefined;
    this.carry = undefined;
    this.current = undefined;
    this.turns.clear();
  }

  private onFrame(p: number): void {
    const start = this.base + this.frames++ * VAD_FRAME;
    const end = start + VAD_FRAME;
    this.lastFrameEnd = end;
    const voiced = p > (this.inSpeech ? TURN.STAY_PROB : TURN.START_PROB);
    this.recent.push(end, p);

    if (voiced) {
      this.lastVoiceEnd = end;
      if (!this.inSpeech) {
        this.inSpeech = true;
        this.speechStart = start;
        this.speechStartWall = this.now();
        this.beganBusy = this.isBusy() && (this.isSpeaking() || !this.current?.accepts);
        this.partFrom = start - this.prerollSamples();
        this.prints.begin(start);
        this.live.begin(start, start - this.prerollSamples());
        this.paused = false;
        this.barged = false;
        this.endSilence = TURN.DOUBT_SILENCE_S;
      } else if (this.paused) {
        this.paused = false;
        this.spec = undefined;
        this.endSilence = TURN.DOUBT_SILENCE_S;
      }
      this.prints.soFar(end);
      this.checkBarge();
      if (this.carry?.accepts && !this.carry.emitted && sec(end - this.speechStart) >= TURN.MIN_SPEECH_S) {
        this.carry = undefined;
        this.barged = false;
        this.checkBarge();
      }
      if (this.inSpeech && sec(end - this.speechStart) >= TURN.MAX_TURN_S) {
        this.endTurn(true);
        return;
      }
      const carried = this.carry ? this.carry.audio.length + Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE) : 0;
      if (this.inSpeech && sec(carried + end - this.partFrom) >= TURN.PART_S) this.closePart(end);
      const asked = this.live.soFar(end);
      if (asked) this.track(asked);
      return;
    }
    if (!this.inSpeech) return;

    const silence = sec(end - this.lastVoiceEnd);
    const spoken = sec(this.lastVoiceEnd - this.speechStart);
    if (spoken < TURN.MIN_SPEECH_S) {
      if (silence >= TURN.BLIP_END_S) this.drop(spoken);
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
    const stt = this.worker.sendsAudioAway === true ? undefined : this.worker.stt(audio, this.prior());
    stt?.catch(() => undefined);
    const spec: Speculation = { audio, stt, voice: this.prints.upTo(this.lastVoiceEnd) };
    this.spec = spec;
    const gen = this.gen;
    if (stt) this.live.wholePhrase(end, stt, this.parts);
    this.track(
      this.worker.turn(audio).then(
        (prob) => {
          if (gen !== this.gen || this.disposed || this.spec !== spec || !this.paused) return;
          if (prob >= TURN.TURN_DONE && !spec.stt) this.endTurn();
          else if (prob >= TURN.TURN_DONE && spec.stt) {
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
                this.endTurn();
                this.emitState();
              },
            ));
          } else {
            this.endSilence = prob >= TURN.UNSURE_PROB ? TURN.UNSURE_SILENCE_S : TURN.DOUBT_SILENCE_S;
            if (sec(this.lastFrameEnd - this.lastVoiceEnd) >= this.endSilence) this.endTurn();
          }
          this.emitState();
        },
        () => undefined,
      ),
    );
  }

  private checkBarge(): void {
    if (this.barged || !this.inSpeech) return;
    const spoken = sec(this.lastVoiceEnd - this.speechStart);
    if (spoken >= TURN.BARGE_MIN_S) this.whose.decide();
    const found = interruptionBy(
      { spoken, startedAt: this.speechStartWall },
      { speaking: this.isSpeaking(), busy: this.isBusy(), turn: this.current, continued: (at) => this.turns.get(this.window.continued(at) ?? "") },
    );
    if (!found) return;
    this.barged = true;
    if (found.kind === "goes-on") this.goOnFrom(found.turn);
    else this.interrupt(found.turn);
  }

  private goOnFrom(back: TurnRecord): void {
    back.retracted = true;
    if (back.replying) this.speakingUntil = 0;
    back.replying = false;
    this.carry = { audio: back.audio, startedAt: back.startedAt, accepts: back.accepts, emitted: back.emitted };
    this.live.goOnFrom(back.text ?? "");
    this.parts = [...back.parts];
    this.voices = [...(back.voices ?? [])];
    this.goesOn = { turn: back, parts: this.parts.length, voices: this.voices.length };
    if (back.parts.length > 0) this.partsStartedAt = back.startedAt;
    if (this.current === back) this.current = undefined;
    if (back.emitted) this.events.onRetract(back.id);
  }

  private interrupt(cur: TurnRecord | undefined): void {
    if (cur) cur.superseded = true;
    this.current = undefined;
    this.speakingUntil = 0;
    this.events.onBargeIn();
  }

  private drop(spoken: number): void {
    if (this.parts.length > 0 || (this.carry && !this.carry.accepts)) return this.endTurn();
    const busy = this.beganBusy || (this.barged && !this.carry) || this.isBusy() || this.aloud.mayEcho(this.speechStartWall);
    const peak = this.recent.peakAfter(this.speechStart);
    const accepts = this.events.onShort?.({ ms: Math.round(spoken * 1000), peak, startedAt: this.speechStartWall, busy });
    if (accepts) return this.endTurn(false, this.carry?.accepts ?? accepts);
    this.clearSpeech();
  }

  private closePart(end: number): void {
    const cut = this.recent.quietEnd(this.partFrom, end);
    if (this.whose.knows) this.closeCarry();
    const audio = this.withCarry(this.audio.slice(this.partFrom, cut));
    this.partsStartedAt = this.phraseStartedAt;
    this.carry = undefined;
    const part = this.worker.stt(audio, this.prior()).then((r) => r.text.trim());
    part.catch(() => undefined);
    this.parts.push(part);
    this.partFrom = cut;
    this.spec = undefined;
  }

  private closeCarry(): void {
    const from = this.goesOn;
    if (!this.carry || !from?.turn.stt) return;
    this.partsStartedAt ??= from.turn.startedAt;
    this.parts.push(from.turn.stt.then((r) => r.text.trim(), () => ""));
    from.parts = this.parts.length;
    this.carry = undefined;
  }

  private endTurn(forced = false, accepts?: Accepts): void {
    const alone = this.audio.slice(this.partFrom, this.lastFrameEnd);
    const audio = this.withCarry(alone);
    const from = this.goesOn && { ...this.goesOn, ...(this.carry ? { alone } : {}) };
    const rec: TurnRecord = {
      ...withoutSpeech(this.newId(), this.now()),
      audio,
      startedAt: this.phraseStartedAt,
      emitted: false,
      forced,
      accepts,
      parts: this.parts,
      stt: this.spec?.stt ?? this.worker.stt(audio, this.prior()),
      voices: [...this.voices, this.spec?.voice ?? this.prints.upTo(this.lastVoiceEnd)],
      ms: Math.round(sec(this.lastVoiceEnd - this.speechStart) * 1000),
    };
    this.aside.newerEnded();
    this.clearSpeech();
    this.whose.ended(rec, from);
  }

  private place(rec: TurnRecord, whose: Whose, from: GoesOn | undefined): void {
    if (whose !== "other") {
      this.window.ended(rec.id, rec.endedAt, rec.forced);
      this.current = this.turns.add(rec);
    } else {
      if (from) this.takeApart(rec, from);
      this.aside.put(rec.id);
    }
    this.deliver(rec);
  }

  private takeApart(rec: TurnRecord, from: GoesOn): void {
    const own = { ...from.turn, id: this.newId(), emitted: false, retracted: false, done: false };
    this.window.ended(own.id, own.endedAt, own.forced);
    this.current = this.turns.add(own);
    this.deliver(own);
    if (from.alone) rec.stt = this.worker.stt(from.alone, this.prior());
    rec.parts = rec.parts.slice(from.parts);
    rec.voices = rec.voices?.slice(from.voices);
  }

  private deliver(rec: TurnRecord): void {
    const { accepts, ms = 0 } = rec;
    const over = (): void => {
      if (this.current === rec) this.current = undefined;
      this.aside.take(rec.id);
      this.window.keep(rec.id);
    };
    this.track(
      Promise.all([Promise.all(rec.parts), rec.stt]).then(
        ([head, r = { text: "", lang: "" }]) => {
          if (this.disposed || rec.retracted) return;
          const text = joinText(...head, r.text.trim());
          rec.text = text;
          if (!text || accepts?.(text) === false) {
            this.events.onNoWords?.(ms, accepts !== undefined);
            over();
            this.emitState();
            return;
          }
          const parsed = SpokenLang.safeParse(r.text.trim() === "" ? "" : r.lang);
          const turn = { turnId: rec.id, text, lang: parsed.success ? parsed.data : this.langOf(text), startedAt: rec.startedAt };
          const voice = voiceOfPhrase(rec.voices ?? []);
          if (this.aside.has(rec.id)) {
            if (this.aside.mayAsk(turn)) this.events.onOtherVoice?.(turn, voice);
            this.emitState();
            return;
          }
          rec.emitted = true;
          this.events.onUserTurn(turn, voice);
        },
        (err: unknown) => {
          if (this.disposed || rec.retracted) return;
          over();
          if (isFatal(err)) this.fail(err, "stt_failed");
          else if (accepts) this.events.onNoWords?.(ms, true);
          else this.events.onTurnError?.("stt_failed", err instanceof Error ? err.message : String(err));
          this.emitState();
        },
      ),
    );
  }

  private clearSpeech(): void {
    if (this.inSpeech) this.live.over();
    this.inSpeech = false;
    this.paused = false;
    this.barged = false;
    this.spec = undefined;
    this.endSilence = TURN.DOUBT_SILENCE_S;
    this.parts = [];
    this.partsStartedAt = undefined;
    this.carry = undefined;
    this.voices = [];
    this.goesOn = undefined;
    this.aside.show();
  }

  private withCarry(audio: Int16Array): Int16Array {
    if (!this.carry) return audio;
    return joinedAfterGap(this.carry.audio, audio, Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE), TURN.MAX_REQUEST_S * MIC_SAMPLE_RATE);
  }

  private prerollSamples(): number {
    return Math.round(TURN.PREROLL_S * MIC_SAMPLE_RATE);
  }

  private isSpeaking(): boolean {
    return this.now() < this.speakingUntil || (this.current?.replying ?? false);
  }

  private get phraseStartedAt(): number {
    return this.partsStartedAt ?? Math.min(this.carry?.startedAt ?? Infinity, this.speechStartWall);
  }

  private waitsForReply(turn: TurnRecord | undefined): turn is TurnRecord {
    return !!turn && !turn.done && this.now() - turn.endedAt < TURN.REPLY_WAIT_MS;
  }

  private isPending(): boolean {
    return this.waitsForReply(this.whose.undecided ?? this.current);
  }

  private isBusy(): boolean {
    return this.isSpeaking() || this.isPending();
  }

  private computeState(): TakerState {
    if (this.isSpeaking()) return "speaking";
    if (this.inSpeech) return "hearing";
    if (this.isPending() || this.aside.waiting) return "thinking";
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

const FATAL = new Set(["worker_crashed", "worker_stopped", "worker_unavailable"]);
const isFatal = (err: unknown): err is VoiceWorkerError => err instanceof VoiceWorkerError && FATAL.has(err.code);

export function isMixedScript(text: string): boolean {
  return /\p{Script=Latin}{2,}/u.test(text) && /\p{Script=Cyrillic}{2,}/u.test(text);
}
