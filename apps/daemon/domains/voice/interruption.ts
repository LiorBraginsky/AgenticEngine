import type { KnownVoice, VoicePrint } from "./known-voice.js";
import type { TurnRecord } from "./turn-records.js";
import { TURN } from "./turn-timing.js";

export interface SpeechNow {
  spoken: number;
  startedAt: number;
}

export interface EngineNow {
  speaking: boolean;
  busy: boolean;
  turn: TurnRecord | undefined;
  mayGoOn(startedAt: number): TurnRecord | undefined;
}

export type Interruption = { kind: "goes-on"; turn: TurnRecord } | { kind: "stops"; turn: TurnRecord | undefined };

export function interruptionBy(speech: SpeechNow, engine: EngineNow): Interruption | undefined {
  if (speech.spoken < TURN.BARGE_MIN_S) return undefined;
  if (engine.speaking && speech.spoken < TURN.BARGE_SPEAKING_MIN_S) return undefined;
  const turn = engine.mayGoOn(speech.startedAt);
  if (turn) return { kind: "goes-on", turn };
  if (!engine.busy || (engine.turn?.forced && !engine.speaking)) return undefined;
  return { kind: "stops", turn: engine.turn };
}

export interface WhoInterruptsDeps {
  readonly known: Pick<KnownVoice, "whose"> | undefined;
  lastWords(): Promise<readonly VoicePrint[]>;
  onOwn(interruption: Interruption): void;
  onOther(was: Interruption | undefined): void;
  onDuck(on: boolean): void;
}

export class WhoInterrupts {
  private phrase = 0;
  private other = false;
  private found: Interruption | undefined;
  private askFrom: number = TURN.VOICE_TELLS_S;
  private asking = false;
  private ducked = false;

  constructor(private readonly deps: WhoInterruptsDeps) {}

  get isOther(): boolean {
    return this.other;
  }

  get undecided(): Interruption | undefined {
    return this.other ? undefined : this.found;
  }

  get ifNotOther(): Interruption | undefined {
    return this.other && this.found ? { kind: "stops", turn: this.found.turn } : this.found;
  }

  hears(found: Interruption | undefined, spoken: number, engineSpeaks: boolean): void {
    if (found || this.other) this.found = found;
    if (!this.found) return;
    if (engineSpeaks && !this.other) this.duck(true);
    if (this.asking || spoken < this.askFrom) return;
    this.askFrom = spoken + TURN.VOICE_AGAIN_S;
    this.asking = true;
    const phrase = this.phrase;
    this.deps.lastWords().then(
      (prints) => {
        if (phrase === this.phrase) this.tells(prints);
      },
      () => undefined,
    );
  }

  decideAsBefore(): void {
    const found = this.undecided;
    if (!found) return;
    this.found = undefined;
    this.deps.onOwn(found);
    this.duck(false);
  }

  decided(): void {
    if (!this.undecided) this.duck(false);
  }

  over(undecided?: Interruption): void {
    this.phrase++;
    this.other = false;
    this.found = undefined;
    this.askFrom = TURN.VOICE_TELLS_S;
    this.asking = false;
    if (!undecided) this.duck(false);
  }

  private tells(prints: readonly VoicePrint[]): void {
    this.asking = false;
    const whose = this.deps.known?.whose(prints) ?? "unsure";
    if (whose === "unsure") return;
    const wasOther = this.other;
    const found = this.found;
    this.other = whose === "other";
    this.found = undefined;
    if (whose === "own" && found) this.deps.onOwn(found);
    if (this.other && !wasOther) this.deps.onOther(found);
    this.duck(false);
  }

  private duck(on: boolean): void {
    if (this.ducked === on) return;
    this.ducked = on;
    this.deps.onDuck(on);
  }
}
