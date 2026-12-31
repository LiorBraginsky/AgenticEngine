import type { ModelClient } from "../models/index.js";
import { KnownVoice } from "./known-voice.js";
import type { PhraseVoice } from "./phrase-voice.js";
import { saidToEngine, type HeardPhrase, type Verdict } from "./said-to-engine.js";
import type { SpokenTurn } from "./spoken-turn.js";
import { judgeTurn } from "./turn-judge.js";
import type { TurnTaker } from "./turn-taker.js";

const MAX_LESSONS = 3;
const PHRASES_FOR_A_SAMPLE = 2;
const ENGINE_SAID_CHARS = 600;

export interface OtherVoicesDeps {
  taker(): Pick<TurnTaker, "takeAside" | "openAside" | "skip" | "state" | "whoSpeaks"> | undefined;
  now(): number;
  toEngine(): boolean;
  model(): ModelClient | undefined;
  questionWaiting(): boolean;
  answer(turn: SpokenTurn): void;
}

interface Lesson {
  turnId: string;
  phrase: HeardPhrase;
  voice: PhraseVoice;
}

interface Pressed {
  turn: SpokenTurn;
  aheadOf: number;
}

export class OtherVoices {
  readonly known = new KnownVoice();
  private asking: AbortController | undefined;
  private learning: AbortController | undefined;
  private lessons: Lesson[] = [];
  private said = { turnId: "", text: "" };
  private lastSkipped: SpokenTurn | undefined;
  private pressed: Pressed[] = [];
  private wrongSample = false;
  private standsBy: SpokenTurn | undefined;

  constructor(private readonly deps: OtherVoicesDeps) {}

  engineSays(turnId: string, sentence: string): void {
    const before = this.said.turnId === turnId ? `${this.said.text} ` : "";
    this.said = { turnId, text: (before + sentence).slice(-ENGINE_SAID_CHARS) };
  }

  answered(turn: SpokenTurn, voice: PhraseVoice, teaches: boolean): void {
    this.stopAsking();
    if (this.known.state === "ready") this.known.judged(voice.prints ?? []);
    else if (teaches && this.deps.toEngine()) this.lessons = [...this.lessons, { turnId: turn.turnId, phrase: this.phraseOf(turn), voice }].slice(-MAX_LESSONS);
  }

  takenBack(turnId: string): void {
    this.lessons = this.lessons.filter((l) => l.turnId !== turnId);
  }

  async heard(turn: SpokenTurn, voice: PhraseVoice): Promise<void> {
    this.stopAsking();
    let next = judgeTurn({ whose: "other", questionWaiting: this.deps.questionWaiting() });
    if (next === "ask" && this.deps.toEngine()) {
      const asking = (this.asking = new AbortController());
      const verdict = await this.ask(this.phraseOf(turn), asking);
      this.known.judged(voice.prints ?? [], verdict);
      next = asking.signal.aborted ? "skip" : judgeTurn({ whose: "other", questionWaiting: this.deps.questionWaiting(), verdict });
    }
    const taker = this.deps.taker();
    if (!taker?.takeAside(turn.turnId)) return;
    if (next === "skip") taker.skip(turn);
    else this.accept(turn);
  }

  goOn(engineIsFree: boolean): void {
    const taker = this.deps.taker();
    const next = this.pressed.shift();
    if (next) {
      if (taker?.openAside(next.turn.turnId, next.aheadOf)) this.deps.answer(next.turn);
      else this.pressed.unshift(next);
      return;
    }
    if (engineIsFree && this.wrongSample) {
      this.wrongSample = false;
      this.known.forget();
    }
    const accepted = this.standsBy;
    if (!engineIsFree || !accepted) return;
    this.standsBy = undefined;
    if (this.deps.questionWaiting()) taker?.skip(accepted);
    else this.accept(accepted);
  }

  skipped(turn: SpokenTurn): void {
    this.lastSkipped = turn;
  }

  forgetSkipped(): void {
    this.lastSkipped = undefined;
  }

  async answerSkipped(turnId: string): Promise<void> {
    const turn = this.lastSkipped;
    if (turn?.turnId !== turnId) return;
    this.lastSkipped = undefined;
    const pressedAt = this.deps.now();
    const taker = this.deps.taker();
    const speech = taker?.whoSpeaks();
    const somebodyElse = speech && this.known.whose(await speech.voice.heard) === "other";
    if (!taker || taker !== this.deps.taker()) return;
    this.wrongSample = true;
    this.pressed.push({ turn, aheadOf: somebodyElse ? speech.startedAt : pressedAt });
    this.goOn(false);
  }

  async learn(): Promise<void> {
    if (this.learning) return;
    const learning = (this.learning = new AbortController());
    try {
      await this.dropMuteLessons();
      for (let lesson = this.nextLesson(learning); lesson; lesson = this.nextLesson(learning)) {
        const verdict = await this.ask(lesson.phrase, learning);
        if (learning.signal.aborted) return;
        if (!this.lessons.includes(lesson)) continue;
        this.takenBack(lesson.turnId);
        this.known.judged(lesson.voice.prints ?? [], verdict);
      }
    } finally {
      this.learning = undefined;
    }
  }

  close(): void {
    this.stopAsking();
    this.lessons = [];
    this.known.forget();
    this.lastSkipped = undefined;
  }

  private accept(turn: SpokenTurn): void {
    const taker = this.deps.taker();
    if (this.pressed.length === 0 && taker?.openAside(turn.turnId)) return this.deps.answer(turn);
    const pushedOut = this.standsBy;
    this.standsBy = turn;
    if (pushedOut) taker?.skip(pushedOut);
  }

  private async dropMuteLessons(): Promise<void> {
    for (const lesson of [...this.lessons]) {
      if (!this.known.canTeach(await lesson.voice.heard)) this.takenBack(lesson.turnId);
    }
  }

  private nextLesson(learning: AbortController): Lesson | undefined {
    const state = this.deps.taker()?.state;
    const free = state === "listening" || state === "speaking";
    const enough = this.known.state === "heard" || this.lessons.length >= PHRASES_FOR_A_SAMPLE;
    return !learning.signal.aborted && free && enough && this.deps.toEngine() && this.known.state !== "ready" ? this.lessons[0] : undefined;
  }

  private async ask(phrase: HeardPhrase, stop: AbortController): Promise<Verdict> {
    const model = this.deps.model();
    return model ? saidToEngine(model, phrase, stop.signal) : "unsure";
  }

  private phraseOf(turn: SpokenTurn): HeardPhrase {
    return { words: turn.text, ...(this.said.text ? { engineSaid: this.said.text } : {}) };
  }

  private stopAsking(): void {
    this.asking?.abort();
    this.learning?.abort();
  }
}
