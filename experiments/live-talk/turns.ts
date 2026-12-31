import type { PhraseVoice } from "../../apps/daemon/domains/voice/phrase-voice.js";
import type { SpokenTurn } from "../../apps/daemon/domains/voice/spoken-turn.js";
import type { Turns, TakerState, TurnTakerOptions } from "../../apps/daemon/domains/voice/taker-options.js";
import { ContinuationWindow } from "../../apps/daemon/domains/voice/continuation.js";
import { ECHO_MARGIN_MS } from "../../apps/daemon/domains/voice/short-words.js";
import { identifyLang, joinText } from "../../apps/daemon/domains/voice/text.js";
import { TurnRecords, withoutSpeech, type TurnRecord } from "../../apps/daemon/domains/voice/turn-records.js";
import { TURN } from "../../apps/daemon/domains/voice/turn-timing.js";
import { SPEECH_SAMPLE_RATE } from "../../packages/voice-wire/src/index.js";
import { wallClock, type Clock } from "./live.js";
import type { LiveTalk, TalkEvent } from "./talk.js";

export const LONG_WAIT_MS = 2 * 60_000;
const WORDS_WAIT_MS = 5_000;
const NO_VOICE: PhraseVoice = { prints: [], heard: Promise.resolve([]) };

export interface EchoRules {
  shortAnswersPass: boolean;
  theirWordsToo: boolean;
  bargeOnWords: boolean;
}
export const ECHO_AS_WRITTEN: EchoRules = { shortAnswersPass: false, theirWordsToo: false, bargeOnWords: false };
export const ECHO_CHANGED: EchoRules = { shortAnswersPass: true, theirWordsToo: true, bargeOnWords: true };

export interface LiveTurnsDeps {
  clock?: Clock;
  phraseQuietMs: number;
  echo?: EchoRules;
  onTurn?(): void;
  onEchoDropped?(ms: number): void;
  onOther?(ev: TalkEvent): void;
}

interface Phrase {
  id: string | undefined;
  text: string;
  startedAt: number;
  duringSound: boolean;
  ended: boolean;
  final: boolean;
  interrupts: boolean;
  carry: { text: string; startedAt: number } | undefined;
}

export const SPEECH_INTERRUPTS_MS = 700;

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function inside(said: string, heard: string): boolean {
  const ours = ` ${wordsIn(said).join(" ")} `;
  const words = wordsIn(heard);
  return words.length > 0 && ours.includes(` ${words.join(" ")} `);
}

export class LiveTurns implements Turns {
  readonly window: ContinuationWindow;
  private readonly clock: Clock;
  private readonly echo: EchoRules;
  private readonly turns = new TurnRecords();
  private phrases: Phrase[] = [];
  private current: TurnRecord | undefined;
  private speakingUntil = 0;
  private lastState: TakerState = "listening";
  private disposed = false;
  private opened = false;
  private muted = false;
  private stopQuiet: (() => void) | undefined;
  private stopWait: (() => void) | undefined;

  constructor(
    private readonly talk: LiveTalk,
    private readonly opts: TurnTakerOptions,
    private readonly deps: LiveTurnsDeps,
  ) {
    this.clock = deps.clock ?? wallClock;
    this.echo = deps.echo ?? ECHO_CHANGED;
    this.window = new ContinuationWindow(TURN.CONTINUE_MS, (id) => opts.events.onTurnKept?.(id));
    void talk.open((ev) => this.event(ev), opts.offered?.() ?? []).then(() => (this.opened = true));
  }

  get state(): TakerState {
    return this.lastState;
  }

  get playbackEndsAt(): number {
    return this.speakingUntil;
  }

  feed(pcm: Int16Array): void {
    if (this.disposed) return;
    if (this.muted) {
      this.muted = false;
      void this.talk.resume("mute");
    }
    if (this.opts.bargeIn === false && this.isSpeaking()) return;
    this.talk.mic(pcm);
  }

  reset(): void {
    if (this.disposed) return;
    this.muted = true;
    this.phrases = [];
    this.stopQuiet?.();
    this.window.keep();
    this.talk.pause("mute");
    this.emitState();
  }

  dispose(): void {
    this.disposed = true;
    this.stopQuiet?.();
    this.stopWait?.();
    this.phrases = [];
    this.turns.clear();
    this.talk.close();
  }

  openTurn(id: string, startedAt = this.clock.now(), current = !this.isBusy()): void {
    const rec = { ...withoutSpeech(id, this.clock.now()), startedAt, forced: false };
    this.turns.set(id, rec);
    if (current) this.current = rec;
  }

  beginReply(turnId: string): boolean {
    const rec = this.turns.get(turnId);
    if (!rec || rec.retracted || rec.superseded || rec.done) return false;
    rec.replying = true;
    this.stopWait?.();
    this.emitState();
    return true;
  }

  endReply(turnId: string): void {
    const rec = this.turns.get(turnId);
    if (!rec) return;
    rec.replying = false;
    rec.done = true;
    if (this.current === rec) this.current = undefined;
    this.stopWait?.();
    void this.talk.resume("wait");
    this.emitState();
  }

  addPlayback(samples: number): number {
    this.speakingUntil = Math.max(this.clock.now(), this.speakingUntil) + (samples / SPEECH_SAMPLE_RATE) * 1000;
    this.emitState();
    return this.speakingUntil;
  }

  stopPlayback(): void {
    this.speakingUntil = 0;
    this.emitState();
  }

  tick(): void {
    this.window.due(this.clock.now(), this.phrases[0]?.startedAt);
    this.emitState();
  }

  whenClearWhoSpeaks(): Promise<void> | undefined {
    return undefined;
  }

  takeAside(): boolean {
    return false;
  }

  openAside(turnId: string): boolean {
    this.openTurn(turnId, 0, true);
    return true;
  }

  skip(turn: SpokenTurn): void {
    this.opts.events.onSkipped?.(turn);
  }

  whoSpeaks(): { startedAt: number; voice: PhraseVoice } | undefined {
    const phrase = this.phrases[0];
    return phrase ? { startedAt: phrase.startedAt, voice: NO_VOICE } : undefined;
  }

  settled(): Promise<void> {
    return Promise.resolve();
  }

  vadSettled(): Promise<void> {
    return Promise.resolve();
  }

  private event(ev: TalkEvent): void {
    if (this.disposed) return;
    switch (ev.kind) {
      case "user-start":
        this.begin(ev.phrase);
        break;
      case "user-words": {
        const phrase = this.find(ev.phrase) ?? this.begin(ev.phrase);
        phrase.text = ev.how === "more" ? phrase.text + ev.text : ev.text;
        phrase.final = ev.final;
        if (phrase.interrupts && phrase.text.trim() !== "" && !this.isEcho(phrase.text)) this.interrupt(phrase);
        if (!phrase.ended) this.opts.events.onPartial?.(joinText(phrase.carry?.text ?? "", phrase.text.trim()), 0);
        if (phrase.ended && phrase.final) this.deliver(phrase);
        else if (this.talk.guarantees.turnEnd === "words") this.endWhenQuiet(phrase);
        break;
      }
      case "user-end": {
        const phrase = this.find(ev.phrase);
        if (phrase) this.end(phrase);
        break;
      }
      case "wants-answer":
        for (const phrase of [...this.phrases]) if (this.talk.guarantees.turnEnd === "words") this.end(phrase);
        break;
      case "renewed":
        this.phrases = [];
        break;
      case "ended":
        if (!this.opened || ev.why === "refused") this.opts.events.onError(`live_${ev.why}`, `Live stopped: ${ev.why}`);
        else this.opts.events.onEnd?.(ev.why === "limit" || ev.why === "slept" ? ev.why : "service");
        return;
      default:
        this.deps.onOther?.(ev);
    }
    this.emitState();
  }

  private find(id: string | undefined): Phrase | undefined {
    return id === undefined ? this.phrases.at(-1) : this.phrases.find((p) => p.id === id);
  }

  private begin(id: string | undefined): Phrase {
    const now = this.clock.now();
    const speaking = this.isSpeaking();
    const phrase: Phrase = { id, text: "", startedAt: now, duringSound: speaking || now < this.speakingUntil + ECHO_MARGIN_MS, ended: false, final: false, interrupts: true, carry: undefined };
    this.phrases.push(phrase);
    if (!speaking || !this.echo.bargeOnWords) this.interrupt(phrase);
    else if (!this.talk.guarantees.wordsDuringSpeech) this.clock.after(SPEECH_INTERRUPTS_MS, () => {
      if (!this.disposed && phrase.interrupts && !phrase.ended && this.phrases.includes(phrase)) this.interrupt(phrase);
    });
    return phrase;
  }

  private interrupt(phrase: Phrase): void {
    phrase.interrupts = false;
    if (this.opts.bargeIn === false) return;
    if (this.isSpeaking()) this.talk.userSpoke();
    const goesOn = this.turns.get(this.window.mayGoOn(phrase.startedAt) ?? "");
    if (goesOn) {
      this.window.retract(goesOn.id);
      goesOn.retracted = true;
      if (goesOn.replying) this.speakingUntil = 0;
      goesOn.replying = false;
      if (this.current === goesOn) this.current = undefined;
      phrase.carry = { text: goesOn.text ?? "", startedAt: goesOn.startedAt };
      this.opts.events.onRetract(goesOn.id);
    } else if (this.isBusy()) {
      if (this.current) this.current.superseded = true;
      this.current = undefined;
      this.speakingUntil = 0;
      this.opts.events.onBargeIn();
    }
  }

  private endWhenQuiet(phrase: Phrase): void {
    this.stopQuiet?.();
    this.stopQuiet = this.clock.after(this.deps.phraseQuietMs, () => {
      this.end(phrase);
      this.emitState();
    });
  }

  private end(phrase: Phrase): void {
    if (phrase.ended || this.disposed) return;
    phrase.ended = true;
    this.stopQuiet?.();
    if (phrase.final || this.talk.guarantees.turnEnd === "words") return this.deliver(phrase);
    this.clock.after(WORDS_WAIT_MS, () => this.deliver(phrase));
  }

  private deliver(phrase: Phrase): void {
    if (this.disposed || !this.phrases.includes(phrase)) return;
    this.phrases = this.phrases.filter((p) => p !== phrase);
    const heard = phrase.text.trim();
    if (heard === "") return;
    if (phrase.duringSound && this.isEcho(heard)) return this.deps.onEchoDropped?.(this.clock.now() - phrase.startedAt);
    if (phrase.interrupts) this.interrupt(phrase);
    const text = joinText(phrase.carry?.text ?? "", heard);
    const now = this.clock.now();
    const rec: TurnRecord = { ...withoutSpeech((this.opts.newId ?? (() => crypto.randomUUID()))(), now), startedAt: phrase.carry?.startedAt ?? phrase.startedAt, forced: false, text };
    this.window.ended(rec.id, now, false);
    this.current = this.turns.add(rec);
    this.waitLong(rec);
    this.deps.onTurn?.();
    this.opts.events.onUserTurn({ turnId: rec.id, text, lang: (this.opts.langOf ?? ((t) => identifyLang(t)))(text), startedAt: rec.startedAt, noConsent: true }, NO_VOICE);
  }

  private isEcho(heard: string): boolean {
    if (this.echo.shortAnswersPass && wordsIn(heard).length < 4) return false;
    return inside(this.talk.spokenBy.ours, heard) || (this.echo.theirWordsToo && inside(this.talk.spokenBy.theirs, heard));
  }

  private waitLong(rec: TurnRecord): void {
    this.stopWait?.();
    this.stopWait = this.clock.after(LONG_WAIT_MS, () => {
      if (this.current === rec && !rec.replying && this.phrases.length === 0) this.talk.pause("wait");
    });
  }

  private isSpeaking(): boolean {
    return this.clock.now() < this.speakingUntil || (this.current?.replying ?? false);
  }

  private isBusy(): boolean {
    return this.isSpeaking() || (this.current !== undefined && !this.current.done);
  }

  private emitState(): void {
    if (this.disposed) return;
    const s: TakerState = this.isSpeaking() ? "speaking" : this.phrases.some((p) => !p.ended) ? "hearing" : this.isBusy() || this.phrases.length > 0 ? "thinking" : "listening";
    if (s === this.lastState) return;
    this.lastState = s;
    this.opts.events.onState(s);
  }
}
