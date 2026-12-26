import { TurnRecords, withoutSpeech, type TurnRecord } from "./turn-records.js";
import { MIC_SAMPLE_RATE, SPEECH_SAMPLE_RATE, SpokenLang } from "@agentic/voice-wire";
import { identifyLang, joinText } from "./text.js";
import { AudioLog } from "./audio-log.js";
import { ContinuationWindow } from "./continuation.js";
import { Aloud, type Accepts, type ShortWordsEvents } from "./short-words.js";
import { LiveCaption, type CaptionView } from "./live-caption.js";
import { VoiceWorkerError, type VoiceWorker } from "./worker-host.js";

export const VAD_FRAME = 512;

export const TURN = {
  START_PROB: 0.5,
  STAY_PROB: 0.35,
  PAUSE_S: 0.2,
  MIN_SPEECH_S: 0.25,
  BLIP_END_S: 0.45,
  TURN_DONE: 0.9,
  UNSURE_PROB: 0.5,
  UNSURE_SILENCE_S: 0.8,
  DOUBT_SILENCE_S: 1.2,
  BARGE_MIN_S: 0.2,
  BARGE_SPEAKING_MIN_S: 0.45,
  CONTINUE_MS: 3000,
  PART_S: 30,
  MAX_TURN_S: 300,
  PREROLL_S: 0.3,
  MERGE_GAP_S: 0.2,
  REPLY_WAIT_MS: 60_000,
  MAX_REQUEST_S: 58,
  INTERIM_S: 1.0,
  CAPTION_WINDOW_S: 3,
  CAPTION_CUT_S: 1,
} as const;

export type TakerState = "listening" | "hearing" | "thinking" | "speaking";

export interface TurnTakerEvents extends Partial<ShortWordsEvents> {
  onState(state: TakerState): void;
  onUserTurn(turn: { turnId: string; text: string; lang: SpokenLang; startedAt: number }): void;
  onRetract(turnId: string): void;
  onTurnKept?(turnId: string): void;
  onBargeIn(): void;
  onError(code: string, message: string): void;
  onTurnError?(code: string, message: string): void;
  onPartial?(text: string, draft: number): void;
}

export type TurnWorker = Pick<VoiceWorker, "vad" | "vadReset" | "turn" | "stt" | "sendsAudioAway">;

export interface TurnTakerOptions {
  worker: TurnWorker;
  events: TurnTakerEvents;
  now?: () => number;
  bargeIn?: boolean;
  newId?: () => string;
  prior?: () => string;
  langOf?: (text: string) => SpokenLang;
  interim?: boolean;
}

type Speculation = { audio: Int16Array; stt: ReturnType<TurnWorker["stt"]> | undefined };

const sec = (samples: number) => samples / MIC_SAMPLE_RATE;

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
  private utterance = 0;
  private interimAt = 0;
  private interimBusy = false;
  private readonly caption = new LiveCaption();
  private recentFrames: { end: number; p: number }[] = [];

  private current: TurnRecord | undefined;
  private readonly turns = new TurnRecords();
  private speakingUntil = 0;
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
    this.interim = opts.interim ?? false;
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
      this.audio.trimBefore((this.inSpeech ? Math.min(this.partFrom, this.caption.from) : this.lastFrameEnd - this.prerollSamples()));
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

  goOn(turnId: string): boolean {
    if (this.disposed || this.inSpeech || (this.isPending() && this.current?.replying !== true)) return false;
    this.current = this.turns.add(withoutSpeech(turnId, this.now()));
    this.emitState();
    return true;
  }

  stillWorking(turnId: string): void {
    const rec = this.turns.get(turnId);
    if (!rec || rec.done) return;
    rec.endedAt = this.now();
    rec.replying = false;
    this.emitState();
  }

  knows(turnId: string): boolean {
    return this.turns.has(turnId);
  }

  openTurn(turnId: string): void {
    const rec = this.turns.add({ ...withoutSpeech(turnId, this.now()), forced: false });
    if (!this.inSpeech && !this.isBusy()) this.current = rec;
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
    this.utterance++;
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
    this.recentFrames.push({ end, p });
    while (this.recentFrames[0]!.end <= end - TURN.CAPTION_CUT_S * MIC_SAMPLE_RATE) this.recentFrames.shift();

    if (voiced) {
      this.lastVoiceEnd = end;
      if (!this.inSpeech) {
        this.inSpeech = true;
        this.speechStart = start;
        this.speechStartWall = this.now();
        this.beganBusy = this.isBusy() && (this.isSpeaking() || !this.current?.accepts);
        this.utterance++;
        this.interimAt = start;
        this.partFrom = start - this.prerollSamples();
        this.caption.begin(start - this.prerollSamples());
        this.paused = false;
        this.barged = false;
        this.endSilence = TURN.DOUBT_SILENCE_S;
      } else if (this.paused) {
        this.paused = false;
        this.spec = undefined;
        this.endSilence = TURN.DOUBT_SILENCE_S;
      }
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
      this.maybeInterim(end);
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
    const spec: Speculation = { audio, stt };
    this.spec = spec;
    const gen = this.gen;
    if (stt && this.events.onPartial) {
      const utterance = this.utterance;
      const startsWith = this.caption.startsWith;
      Promise.all([stt, ...this.parts]).then(
        ([r, ...head]) => {
          if (gen !== this.gen || this.disposed || this.utterance !== utterance || this.caption.reaches(end)) return;
          const text = joinText(...head, r.text.trim());
          if (text === "") return;
          this.caption.openAt(end);
          this.emitPartial(this.caption.replace(text, this.heardLang(r), this.caption.startsWith === startsWith), end);
        },
        () => undefined,
      );
    }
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
    if (spoken < TURN.BARGE_MIN_S) return;
    if (this.isSpeaking() && spoken < TURN.BARGE_SPEAKING_MIN_S) return;
    const back = this.turns.get(this.window.continued(this.speechStartWall) ?? "");
    if (back) {
      this.barged = true;
      back.retracted = true;
      if (back.replying) this.speakingUntil = 0;
      back.replying = false;
      this.carry = { audio: back.audio, startedAt: back.startedAt, accepts: back.accepts, emitted: back.emitted };
      this.caption.startWith(back.text ?? "");
      this.parts = back.parts;
      if (back.parts.length > 0) this.partsStartedAt = back.startedAt;
      if (this.current === back) this.current = undefined;
      if (back.emitted) this.events.onRetract(back.id);
      return;
    }
    if (!this.isBusy()) return;
    const cur = this.current;
    if (cur?.forced && !this.isSpeaking()) return;
    this.barged = true;
    if (cur) cur.superseded = true;
    this.current = undefined;
    this.speakingUntil = 0;
    this.events.onBargeIn();
  }

  private drop(spoken: number): void {
    if (this.parts.length > 0 || (this.carry && !this.carry.accepts)) return this.endTurn();
    const busy = this.beganBusy || (this.barged && !this.carry) || this.isBusy() || this.aloud.mayEcho(this.speechStartWall);
    const peak = Math.max(...this.recentFrames.filter((f) => f.end > this.speechStart).map((f) => f.p));
    const accepts = this.events.onShort?.({ ms: Math.round(spoken * 1000), peak, startedAt: this.speechStartWall, busy });
    if (accepts) return this.endTurn(false, this.carry?.accepts ?? accepts);
    this.clearSpeech();
  }

  private closePart(end: number): void {
    const cut = this.quietFrameEnd(this.partFrom, end);
    const audio = this.withCarry(this.audio.slice(this.partFrom, cut));
    this.partsStartedAt ??= Math.min(this.carry?.startedAt ?? Infinity, this.speechStartWall);
    this.carry = undefined;
    const part = this.worker.stt(audio, this.prior()).then((r) => r.text.trim());
    part.catch(() => undefined);
    this.parts.push(part);
    this.partFrom = cut;
    this.spec = undefined;
  }

  private endTurn(forced = false, accepts?: Accepts): void {
    const ms = Math.round(sec(this.lastVoiceEnd - this.speechStart) * 1000);
    const audio = this.withCarry(this.audio.slice(this.partFrom, this.lastFrameEnd));
    const parts = this.parts;
    const stt = this.spec?.stt ?? this.worker.stt(audio, this.prior());
    const rec: TurnRecord = {
      id: this.newId(),
      audio,
      endedAt: this.now(),
      startedAt: this.partsStartedAt ?? Math.min(this.carry?.startedAt ?? Infinity, this.speechStartWall),
      emitted: false,
      retracted: false,
      superseded: false,
      replying: false,
      done: false,
      forced,
      accepts,
      parts,
    };
    this.window.ended(rec.id, rec.endedAt, forced);
    this.current = this.turns.add(rec);
    this.clearSpeech();
    this.track(
      Promise.all([Promise.all(parts), stt]).then(
        ([head, r]) => {
          if (this.disposed || rec.retracted) return;
          const text = joinText(...head, r.text.trim());
          rec.text = text;
          if (!text || accepts?.(text) === false) {
            this.events.onNoWords?.(ms, accepts !== undefined);
            if (this.current === rec) this.current = undefined;
            this.window.keep(rec.id);
            this.emitState();
            return;
          }
          rec.emitted = true;
          const parsed = SpokenLang.safeParse(r.text.trim() === "" ? "" : r.lang);
          const lang = parsed.success ? parsed.data : this.langOf(text);
          this.events.onUserTurn({ turnId: rec.id, text, lang, startedAt: rec.startedAt });
        },
        (err: unknown) => {
          if (this.disposed || rec.retracted) return;
          if (this.current === rec) this.current = undefined;
          this.window.keep(rec.id);
          if (isFatal(err)) this.fail(err, "stt_failed");
          else if (accepts) this.events.onNoWords?.(ms, true);
          else this.events.onTurnError?.("stt_failed", err instanceof Error ? err.message : String(err));
          this.emitState();
        },
      ),
    );
  }

  private maybeInterim(end: number): void {
    if (!this.interim || this.worker.sendsAudioAway === true || !this.events.onPartial || this.interimBusy || this.paused) return;
    if (sec(end - Math.max(this.interimAt, this.caption.from)) < TURN.INTERIM_S) return;
    this.interimAt = end;
    this.interimBusy = true;
    const gen = this.gen;
    const window = this.caption.window;
    const from = this.caption.from;
    const close = sec(end - from) >= TURN.CAPTION_WINDOW_S;
    const to = close ? this.quietFrameEnd(from, end) : end;
    this.track(
      this.worker.stt(this.audio.slice(from, to), this.prior(), { caption: true, ...(this.caption.lang ? { lang: this.caption.lang } : {}) }).then(
        (r) => {
          this.interimBusy = false;
          if (gen !== this.gen || this.disposed || this.caption.window !== window || !this.inSpeech) return;
          const text = r.text.trim();
          if (close) {
            this.caption.openAt(to);
            this.emitPartial(this.caption.close(text, this.heardLang(r)), to);
          } else this.emitPartial(this.caption.hear(text, this.heardLang(r), this.prior()), to);
        },
        () => {
          this.interimBusy = false;
        },
      ),
    );
  }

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

  private emitPartial(view: CaptionView, to: number): void {
    if (this.caption.show(view, to)) this.events.onPartial?.(view.text, view.draft);
  }

  private heardLang(heard: { text: string; lang: string }): SpokenLang {
    const named = SpokenLang.safeParse(heard.lang);
    return named.success ? named.data : this.langOf(heard.text);
  }

  private clearSpeech(): void {
    if (this.inSpeech) this.utterance++;
    this.inSpeech = false;
    this.paused = false;
    this.barged = false;
    this.spec = undefined;
    this.endSilence = TURN.DOUBT_SILENCE_S;
    this.parts = [];
    this.partsStartedAt = undefined;
    this.carry = undefined;
  }

  private withCarry(audio: Int16Array): Int16Array {
    if (!this.carry) return audio;
    const gap = Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE);
    const out = new Int16Array(this.carry.audio.length + gap + audio.length);
    out.set(this.carry.audio, 0);
    out.set(audio, this.carry.audio.length + gap);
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

const FATAL = new Set(["worker_crashed", "worker_stopped", "worker_unavailable"]);
const isFatal = (err: unknown): err is VoiceWorkerError => err instanceof VoiceWorkerError && FATAL.has(err.code);

export function isMixedScript(text: string): boolean {
  return /\p{Script=Latin}{2,}/u.test(text) && /\p{Script=Cyrillic}{2,}/u.test(text);
}
