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
  taker(): Pick<TurnTaker, "accept" | "skip" | "openTurn" | "state"> | undefined;
  model(): ModelClient | undefined;
  questionWaiting(): boolean;
  answer(turn: SpokenTurn): void;
}

interface Lesson {
  turnId: string;
  phrase: HeardPhrase;
  voice: PhraseVoice;
}

export class OtherVoices {
  readonly known = new KnownVoice();
  private readonly closed = new AbortController();
  private asking: AbortController | undefined;
  private learning: AbortController | undefined;
  private lessons: Lesson[] = [];
  private said = { turnId: "", text: "" };
  private lastSkipped: SpokenTurn | undefined;

  constructor(private readonly deps: OtherVoicesDeps) {}

  engineSays(turnId: string, sentence: string): void {
    const before = this.said.turnId === turnId ? `${this.said.text} ` : "";
    this.said = { turnId, text: (before + sentence).slice(-ENGINE_SAID_CHARS) };
  }

  answered(turn: SpokenTurn, voice: PhraseVoice, teaches: boolean): void {
    this.stopAsking();
    if (this.known.state === "ready") this.known.judged(voice.prints ?? []);
    else if (teaches) this.lessons = [...this.lessons, { turnId: turn.turnId, phrase: this.phraseOf(turn), voice }].slice(-MAX_LESSONS);
  }

  takenBack(turnId: string): void {
    this.lessons = this.lessons.filter((l) => l.turnId !== turnId);
  }

  async heard(turn: SpokenTurn, voice: PhraseVoice): Promise<void> {
    this.stopAsking();
    let next = judgeTurn({ whose: "other", questionWaiting: this.deps.questionWaiting() });
    if (next === "ask") {
      const asking = (this.asking = new AbortController());
      const verdict = await this.ask(this.phraseOf(turn), asking);
      if (this.closed.signal.aborted) return;
      if (!asking.signal.aborted) this.known.judged(voice.prints ?? [], verdict);
      next = judgeTurn({ whose: "other", questionWaiting: this.deps.questionWaiting(), verdict });
    }
    if (next === "skip") this.deps.taker()?.skip(turn.turnId);
    else if (this.deps.taker()?.accept(turn.turnId)) this.deps.answer(turn);
  }

  skipped(turn: SpokenTurn): void {
    this.lastSkipped = turn;
  }

  forgetSkipped(): void {
    this.lastSkipped = undefined;
  }

  answerSkipped(turnId: string): void {
    const turn = this.lastSkipped;
    if (turn?.turnId !== turnId) return;
    this.lastSkipped = undefined;
    this.known.forget();
    this.lessons = [];
    this.deps.taker()?.openTurn(turnId);
    this.deps.answer(turn);
  }

  async learn(): Promise<void> {
    if (this.learning) return;
    const learning = (this.learning = new AbortController());
    try {
      await this.dropMuteLessons();
      for (let lesson = this.nextLesson(learning); lesson; lesson = this.nextLesson(learning)) {
        const verdict = await this.ask(lesson.phrase, learning);
        if (this.closed.signal.aborted || learning.signal.aborted) return;
        if (!this.lessons.includes(lesson)) continue;
        this.takenBack(lesson.turnId);
        this.known.judged(lesson.voice.prints ?? [], verdict);
      }
    } finally {
      this.learning = undefined;
    }
  }

  close(): void {
    this.closed.abort();
    this.lessons = [];
    this.known.forget();
    this.lastSkipped = undefined;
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
    return !learning.signal.aborted && free && enough && this.known.state !== "ready" ? this.lessons[0] : undefined;
  }

  private async ask(phrase: HeardPhrase, stop: AbortController): Promise<Verdict> {
    const model = this.closed.signal.aborted ? undefined : this.deps.model();
    return model ? saidToEngine(model, phrase, AbortSignal.any([this.closed.signal, stop.signal])) : "unsure";
  }

  private phraseOf(turn: SpokenTurn): HeardPhrase {
    return { words: turn.text, ...(this.said.text ? { engineSaid: this.said.text } : {}) };
  }

  private stopAsking(): void {
    this.asking?.abort();
    this.learning?.abort();
  }
}
