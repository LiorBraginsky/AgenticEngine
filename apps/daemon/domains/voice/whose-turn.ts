import type { KnownVoice, Whose } from "./known-voice.js";
import { background } from "@agentic/kernel";
import { voiceOfPhrase } from "./phrase-voice.js";
import type { TurnRecord } from "./turn-records.js";

export const VOICE_WAIT_MS = 100;

export interface GoesOn {
  turn: TurnRecord;
  startedAt: number;
  parts: number;
  voices: number;
  alone?: Int16Array;
}

export type OnWhose = (rec: TurnRecord, whose: Whose, apartFrom: GoesOn | undefined) => void;

export class WhoseTurn {
  private waiting: { rec: TurnRecord; from: GoesOn | undefined; timer?: ReturnType<typeof setTimeout> } | undefined;

  constructor(
    private readonly known: Pick<KnownVoice, "state" | "whose"> | undefined,
    private readonly onWhose: OnWhose,
  ) {}

  get undecided(): TurnRecord | undefined {
    return this.waiting?.rec;
  }

  get knows(): boolean {
    return this.known?.state === "ready";
  }

  ended(rec: TurnRecord, from: GoesOn | undefined): void {
    const voice = voiceOfPhrase(rec.voices ?? []);
    if (!this.knows || voice.prints) return this.tell(rec, from);
    const waiting: NonNullable<typeof this.waiting> = { rec, from };
    this.waiting = waiting;
    const decide = (): void => {
      if (this.waiting === waiting) this.decide();
    };
    voice.heard.then(decide, decide);
    const heard = Promise.allSettled([...rec.parts, rec.stt]).then(() => {
      if (this.waiting === waiting) waiting.timer = setTimeout(decide, VOICE_WAIT_MS);
    });
    background(heard, "voice");
  }

  decide(): void {
    const waiting = this.stop();
    if (waiting) this.tell(waiting.rec, waiting.from);
  }

  stop(): typeof this.waiting {
    const waiting = this.waiting;
    this.waiting = undefined;
    clearTimeout(waiting?.timer);
    return waiting;
  }

  private tell(rec: TurnRecord, from: GoesOn | undefined): void {
    const voices = rec.voices ?? [];
    const whose = (pieces: typeof voices): Whose => this.known?.whose(voiceOfPhrase(pieces).prints ?? []) ?? "unsure";
    if (from && whose(voices.slice(from.voices)) === "other") return this.onWhose(rec, "other", from);
    this.onWhose(rec, whose(voices), undefined);
  }
}
