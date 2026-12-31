import { TurnRecords, withoutSpeech, type TurnRecord } from "./turn-records.js";
import { interruptionBy, WhoInterrupts, type Interruption } from "./interruption.js";
import { TURN } from "./turn-timing.js";
import { spokenTurn, type SpokenTurn } from "./spoken-turn.js";
import { Aside } from "./aside.js";
import type { Whose } from "./known-voice.js";
import { SpeechPrints, voiceOfPhrase, WINDOW_SAMPLES, type PhraseVoice } from "./phrase-voice.js";
import type { TakerState, TurnTakerEvents, TurnTakerOptions, TurnWorker } from "./taker-options.js";
import { whenItMayEnd } from "./phrase-end.js";
import { WhoseTurn, type Before, type GoesOn } from "./whose-turn.js";
import { background } from "@agentic/kernel";
import { MIC_SAMPLE_RATE, SPEECH_SAMPLE_RATE, SpokenLang } from "@agentic/voice-wire";
import { identifyLang } from "./text.js";
import { asOnePhrase, type Heard } from "./listening.js";
import { AudioLog, joinedAfterGap } from "./audio-log.js";
import { RecentVoice } from "./recent-voice.js";
import { ContinuationWindow } from "./continuation.js";
import { Aloud, type Accepts } from "./short-words.js";
import { LiveWords } from "./live-words.js";
import { UnderWay } from "./under-way.js";
import { isFatal } from "./worker-host.js";

export const VAD_FRAME = 512;

export type { TakerState, TurnWorker } from "./taker-options.js";
export { isMixedScript } from "./phrase-end.js";

type Speculation = { audio: Int16Array; stt: ReturnType<TurnWorker["stt"]> | undefined; voice: PhraseVoice };

const PREROLL_SAMPLES = Math.round(TURN.PREROLL_S * MIC_SAMPLE_RATE);
const sec = (samples: number) => samples / MIC_SAMPLE_RATE;

export class TurnTaker {
  private readonly worker: TurnWorker;
  private readonly events: TurnTakerEvents;
  private readonly now: () => number;
  private readonly bargeIn: boolean;
  private readonly newId: () => string;
  private readonly hear: (audio: Int16Array) => Promise<Heard>;
  private readonly langOf: (text: string) => SpokenLang;
  readonly window: ContinuationWindow;

  private readonly audio = new AudioLog();
  private base = 0;
  private frames = 0;
  private lastFrameEnd = 0;
  private gen = 0;
  private readonly underWay = new UnderWay();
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
  private parts: Promise<Heard>[] = [];
  private partsStartedAt: number | undefined;
  private voices: readonly PhraseVoice[] = [];
  private readonly prints: SpeechPrints;
  private goesOn: GoesOn | undefined;
  private readonly live: LiveWords;
  private readonly recent = new RecentVoice(TURN.CAPTION_CUT_S * MIC_SAMPLE_RATE);

  private current: TurnRecord | undefined;
  readonly turns = new TurnRecords();
  private readonly whose: WhoseTurn;
  private readonly voice: WhoInterrupts;
  private clear: (() => void)[] = [];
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
    const prior = opts.prior ?? (() => "");
    this.hear = (audio) => this.worker.stt(audio, prior(), opts.offered ? { offered: opts.offered() } : {});
    this.langOf = opts.langOf ?? ((text) => identifyLang(text));
    this.live = new LiveWords({
      interim: () => opts.interim === true && this.worker.sendsAudioAway !== true && !this.paused,
      listen: (from, to, lang) => this.worker.stt(this.audio.slice(from, to), prior(), { caption: true, ...(lang ? { lang } : {}) }),
      quietEnd: (from, end) => this.recent.quietEnd(from, end),
      prior,
      langOf: this.langOf,
      onPartial: this.events.onPartial && ((text, draft) => this.events.onPartial?.(text, draft)),
    });
    this.prints = new SpeechPrints((from, end) => this.audio.slice(from, end), this.worker.voices && ((pcm) => this.worker.voices!(pcm)));
    this.whose = new WhoseTurn(opts.known, (rec, whose, before) => {
      if (!this.disposed) this.place(rec, whose, before);
      this.voice.decided();
      this.emitState();
    });
    this.voice = new WhoInterrupts({
      known: opts.known,
      lastWords: () => this.prints.last(this.lastVoiceEnd),
      onOwn: (found) => {
        this.interruptedBy(found);
        this.emitState();
      },
      onOther: (was) => {
        if (this.paused && was?.kind === "goes-on") this.speculate(this.lastFrameEnd);
        this.emitState();
      },
      onDuck: (on) => this.events.onDuck?.(on),
    });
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
    this.underWay.next(async () => {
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
      this.audio.trimBefore(this.inSpeech ? Math.min(this.partFrom, this.live.from, this.lastVoiceEnd - WINDOW_SAMPLES) : this.lastFrameEnd - PREROLL_SAMPLES);
      this.tick();
    });
  }

  reset(): void {
    if (this.disposed) return;
    this.gen++;
    this.audio.clear();
    this.lastFrameEnd = this.base = this.audio.end;
    this.frames = 0;
    this.clearSpeech();
    this.window.keep();
    this.underWay.track(this.worker.vadReset().catch((err: unknown) => this.fail(err, "vad_failed")));
    this.emitState();
  }

  goOn(turnId: string): boolean {
    if (this.disposed || this.inSpeech || (this.isPending() && this.current?.replying !== true)) return false;
    this.current = this.turns.add(withoutSpeech(turnId, this.now()));
    this.emitState();
    return true;
  }

  stillWorking(turnId: string): void {
    if (this.turns.stillWorking(turnId, this.now())) this.emitState();
  }

  openTurn(id: string, startedAt = this.now(), current = !this.inSpeech && !this.isBusy()): void {
    const rec = this.turns.add({ ...withoutSpeech(id, this.now()), startedAt, forced: false });
    if (current) this.current = rec;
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
      this.openTurn(turnId, 0, true);
    }
    this.emitState();
    return free;
  }

  skip(turn: SpokenTurn): void {
    this.aside.skip(turn);
    this.emitState();
  }

  beginReply(turnId: string): boolean {
    if (!this.turns.beginReply(turnId)) return false;
    this.emitState();
    return true;
  }

  endReply(turnId: string): void {
    const rec = this.turns.endReply(turnId);
    if (!rec) return;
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

  whenClearWhoSpeaks(): Promise<void> | undefined {
    return this.unclearWhoSpeaks ? new Promise((resolve) => this.clear.push(resolve)) : undefined;
  }

  tick(): void {
    const undecided = this.inSpeech && !this.barged && !this.voice.isOther ? this.speechStartWall : this.whose.undecided?.startedAt;
    this.window.due(this.now(), undecided);
    this.emitState();
  }

  settled(): Promise<void> {
    return this.underWay.settled();
  }

  vadSettled(): Promise<void> {
    return this.underWay.inOrder();
  }

  dispose(): void {
    this.voice.over();
    this.disposed = true;
    for (const go of this.clear.splice(0)) go();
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
        this.partFrom = start - PREROLL_SAMPLES;
        this.prints.begin(start);
        this.live.begin(start, start - PREROLL_SAMPLES);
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
      this.dropShortAnswer();
      if (this.inSpeech && sec(end - this.speechStart) >= TURN.MAX_TURN_S) {
        this.endTurn(true);
        return;
      }
      const carried = this.carry ? this.carry.audio.length + Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE) : 0;
      if (this.inSpeech && sec(carried + end - this.partFrom) >= TURN.PART_S) this.closePart(end);
      const asked = this.live.soFar(end);
      if (asked) this.underWay.track(asked);
      return;
    }
    if (!this.inSpeech) return;

    const silence = sec(end - this.lastVoiceEnd);
    const spoken = sec(this.lastVoiceEnd - this.speechStart);
    if (silence >= TURN.PAUSE_S && spoken < TURN.VOICE_TELLS_S) {
      this.voice.decideAsBefore();
      this.dropShortAnswer();
    }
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
    const stt = this.worker.sendsAudioAway === true ? undefined : this.hear(audio);
    stt?.catch(() => undefined);
    const spec: Speculation = (this.spec = { audio, stt, voice: this.prints.upTo(this.lastVoiceEnd) });
    const gen = this.gen;
    if (stt) this.live.wholePhrase(end, stt, this.mayGoOnFrom?.parts ?? this.parts);
    this.underWay.track(
      whenItMayEnd(this.worker.turn(audio), stt, (silence) => {
        if (gen !== this.gen || this.disposed || this.spec !== spec || !this.paused) return;
        this.endSilence = silence;
        if (sec(this.lastFrameEnd - this.lastVoiceEnd) >= this.endSilence) this.endTurn();
        this.emitState();
      }),
    );
  }

  private checkBarge(): void {
    if (this.barged || !this.inSpeech) return;
    const spoken = sec(this.lastVoiceEnd - this.speechStart);
    if (spoken >= TURN.BARGE_MIN_S) this.whose.decide();
    const found = interruptionBy(
      { spoken, startedAt: this.speechStartWall },
      { speaking: this.isSpeaking(), busy: this.isBusy(), turn: this.current, mayGoOn: (at) => this.turns.get(this.window.mayGoOn(at) ?? "") },
    );
    if (this.whose.knows) this.voice.hears(found, spoken, this.isSpeaking());
    else if (found) this.interruptedBy(found);
  }

  private dropShortAnswer(): void {
    if (!this.carry?.accepts || this.carry.emitted || sec(this.lastVoiceEnd - this.speechStart) < TURN.MIN_SPEECH_S) return;
    this.carry = undefined;
    this.barged = false;
    this.checkBarge();
  }

  private interruptedBy(found: Interruption | undefined): void {
    if (!found) return;
    this.barged = true;
    if (found.kind === "stops") return this.interrupt(found.turn);
    this.takeBack(found.turn);
    this.goOnFrom(found.turn);
  }

  private takeBack(back: TurnRecord): void {
    this.window.retract(back.id);
    back.retracted = true;
    if (back.replying) this.speakingUntil = 0;
    back.replying = false;
    if (this.current === back) this.current = undefined;
    if (back.emitted) this.events.onRetract(back.id);
  }

  private get mayGoOnFrom(): TurnRecord | undefined {
    const found = this.voice.undecided;
    const back = found?.kind === "goes-on" ? found.turn : undefined;
    return back && (!back.accepts || back.emitted) ? back : undefined;
  }

  private goOnFrom(back: TurnRecord): void {
    this.carry = { audio: back.audio, startedAt: back.startedAt, accepts: back.accepts, emitted: back.emitted };
    if (!this.paused) this.live.goOnFrom(back.text ?? "");
    this.parts = [...back.parts];
    this.voices = [...(back.voices ?? [])];
    this.goesOn = { turn: back, parts: this.parts.length, voices: this.voices.length };
    if (back.parts.length > 0) this.partsStartedAt = back.startedAt;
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
    const accepts = this.events.onShort?.({ ms: Math.round(spoken * 1000), peak: this.recent.peakAfter(this.speechStart), startedAt: this.speechStartWall, busy });
    if (accepts) return this.endTurn(false, this.carry?.accepts ?? accepts);
    this.clearSpeech();
  }

  private closePart(end: number): void {
    if (this.mayGoOnFrom) this.voice.decideAsBefore();
    const cut = this.recent.quietEnd(this.partFrom, end);
    if (this.whose.knows) this.closeCarry();
    const audio = this.withCarry(this.audio.slice(this.partFrom, cut));
    this.partsStartedAt = this.phraseStartedAt;
    this.carry = undefined;
    const part = this.hear(audio);
    part.catch(() => undefined);
    this.parts.push(part);
    this.partFrom = cut;
    this.spec = undefined;
  }

  private closeCarry(): void {
    const from = this.goesOn;
    if (!this.carry || !from?.turn.stt) return;
    this.partsStartedAt ??= from.turn.startedAt;
    this.parts.push(from.turn.stt.catch(() => ({ text: "", lang: "" })));
    from.parts = this.parts.length;
    this.carry = undefined;
  }

  private endTurn(forced = false, accepts?: Accepts): void {
    const { ifNotOther: interrupts, isOther: otherSoFar } = this.voice;
    if (this.mayGoOnFrom) this.goOnFrom(this.mayGoOnFrom);
    const alone = this.audio.slice(this.partFrom, this.lastFrameEnd);
    const audio = this.withCarry(alone);
    const goesOn = this.goesOn && { ...this.goesOn, ...(this.carry ? { alone } : {}) };
    const rec: TurnRecord = {
      ...withoutSpeech(this.newId(), this.now()),
      audio,
      startedAt: this.phraseStartedAt,
      emitted: false,
      forced,
      accepts,
      parts: this.parts,
      stt: this.spec?.stt ?? this.hear(audio),
      voices: [...this.voices, this.spec?.voice ?? this.prints.upTo(this.lastVoiceEnd)],
      ms: Math.round(sec(this.lastVoiceEnd - this.speechStart) * 1000),
    };
    this.aside.newerEnded();
    this.clearSpeech(interrupts);
    this.whose.ended(rec, { goesOn, interrupts, otherSoFar });
  }

  private place(rec: TurnRecord, whose: Whose, { goesOn, interrupts }: Before): void {
    if (whose !== "other") {
      if (interrupts?.kind === "goes-on") this.takeBack(interrupts.turn);
      else if (interrupts) this.interrupt(interrupts.turn);
      this.window.ended(rec.id, rec.endedAt, rec.forced);
      this.current = this.turns.add(rec);
    } else {
      if (goesOn) this.takeApart(rec, goesOn);
      this.aside.put(rec.id);
    }
    this.deliver(rec);
  }

  private takeApart(rec: TurnRecord, from: GoesOn): void {
    if (from.turn.retracted) {
      const own = { ...from.turn, id: this.newId(), emitted: false, retracted: false, done: false };
      this.window.ended(own.id, own.endedAt, own.forced);
      this.deliver((this.current = this.turns.add(own)));
    }
    if (from.alone) rec.stt = this.hear(from.alone);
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
    const onceDecided = <T>(tell: (heard: T) => void) => (heard: T): void => {
      const clear = this.mayBeTakenBack(rec) ? this.whenClearWhoSpeaks() : undefined;
      if (clear) background(clear.then(() => tell(heard)), "voice");
      else tell(heard);
    };
    this.underWay.track(
      Promise.all([Promise.all(rec.parts), rec.stt]).then(
        onceDecided(([head, last = { text: "", lang: "" }]) => {
          if (this.disposed || rec.retracted) return;
          const turn = spokenTurn(rec, asOnePhrase([...head, last]), this.langOf);
          rec.text = turn.text;
          if (!turn.text || accepts?.(turn.text) === false) {
            this.events.onNoWords?.(ms, accepts !== undefined);
            over();
            this.emitState();
            return;
          }
          const voice = voiceOfPhrase(rec.voices ?? []);
          if (this.aside.has(rec.id)) {
            if (this.aside.mayAsk(turn)) this.events.onOtherVoice?.(turn, voice);
            this.emitState();
            return;
          }
          rec.emitted = true;
          this.events.onUserTurn(turn, voice);
        }),
        onceDecided((err: unknown) => {
          if (this.disposed || rec.retracted) return;
          over();
          if (isFatal(err)) this.fail(err, "stt_failed");
          else if (accepts) this.events.onNoWords?.(ms, true);
          else this.events.onTurnError?.("stt_failed", err instanceof Error ? err.message : String(err));
          this.emitState();
        }),
      ),
    );
  }

  private clearSpeech(undecided = this.whose.interrupts): void {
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
    this.voice.over(undecided);
    this.aside.show();
  }

  private withCarry(audio: Int16Array): Int16Array {
    const before = this.carry ?? this.mayGoOnFrom;
    if (!before) return audio;
    return joinedAfterGap(before.audio, audio, Math.round(TURN.MERGE_GAP_S * MIC_SAMPLE_RATE), TURN.MAX_REQUEST_S * MIC_SAMPLE_RATE);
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

  private get unclearWhoSpeaks(): boolean {
    return this.voice.undecided !== undefined || this.whose.interrupts !== undefined;
  }

  private mayBeTakenBack(rec: TurnRecord): boolean {
    return [this.voice.undecided, this.whose.interrupts].some((found) => found?.kind === "goes-on" && found.turn === rec);
  }

  private computeState(): TakerState {
    if (this.isSpeaking()) return "speaking";
    if (this.inSpeech) return "hearing";
    if (this.isPending() || this.aside.waiting) return "thinking";
    return "listening";
  }

  private emitState(): void {
    if (this.disposed) return;
    if (!this.unclearWhoSpeaks) for (const go of this.clear.splice(0)) go();
    const s = this.computeState();
    if (s === this.lastState) return;
    this.lastState = s;
    this.events.onState(s);
  }

  private fail(err: unknown, fallback: string): void {
    const code = isFatal(err) ? err.code : fallback;
    this.events.onError(code, err instanceof Error ? err.message : String(err));
  }
}
