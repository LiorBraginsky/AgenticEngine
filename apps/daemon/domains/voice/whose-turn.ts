import type { KnownVoice, Whose } from "./known-voice.js";
import { background } from "@agentic/kernel";
import type { Interruption } from "./interruption.js";
import { voiceOfPhrase } from "./phrase-voice.js";
import type { TurnRecord } from "./turn-records.js";

export const VOICE_WAIT_MS = 100;

export interface GoesOn {
  turn: TurnRecord;
  parts: number;
  voices: number;
  alone?: Int16Array;
}

export interface Before {
  goesOn?: GoesOn | undefined;
  interrupts?: Interruption | undefined;
  otherSoFar?: boolean;
}

export type OnWhose = (rec: TurnRecord, whose: Whose, before: Before) => void;

export class WhoseTurn {
  private waiting: { rec: TurnRecord; before: Before; timer?: ReturnType<typeof setTimeout> } | undefined;

  constructor(
    private readonly known: Pick<KnownVoice, "state" | "whose"> | undefined,
    private readonly onWhose: OnWhose,
  ) {}

  get undecided(): TurnRecord | undefined {
    return this.waiting?.rec;
  }

  get interrupts(): Interruption | undefined {
    return this.waiting?.before.interrupts;
  }

  get knows(): boolean {
    return this.known?.state === "ready";
  }

  ended(rec: TurnRecord, before: Before): void {
    const voice = voiceOfPhrase(rec.voices ?? []);
    if (!this.knows || voice.prints) return this.tell(rec, before);
    const waiting: NonNullable<typeof this.waiting> = { rec, before };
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
    if (waiting) this.tell(waiting.rec, waiting.before);
  }

  private stop(): typeof this.waiting {
    const waiting = this.waiting;
    this.waiting = undefined;
    clearTimeout(waiting?.timer);
    return waiting;
  }

  private tell(rec: TurnRecord, before: Before): void {
    const voices = rec.voices ?? [];
    const whose = (pieces: typeof voices): Whose => {
      const told = this.known?.whose(voiceOfPhrase(pieces).prints ?? []) ?? "unsure";
      return told === "unsure" && before.otherSoFar ? "other" : told;
    };
    const { goesOn } = before;
    if (goesOn && whose(voices.slice(goesOn.voices)) === "other") return this.onWhose(rec, "other", before);
    this.onWhose(rec, whose(voices), { interrupts: before.interrupts });
  }
}
