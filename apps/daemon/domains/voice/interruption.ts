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
  continued(startedAt: number): TurnRecord | undefined;
}

export type Interruption = { kind: "goes-on"; turn: TurnRecord } | { kind: "stops"; turn: TurnRecord | undefined };

export function interruptionBy(speech: SpeechNow, engine: EngineNow): Interruption | undefined {
  if (speech.spoken < TURN.BARGE_MIN_S) return undefined;
  if (engine.speaking && speech.spoken < TURN.BARGE_SPEAKING_MIN_S) return undefined;
  const turn = engine.continued(speech.startedAt);
  if (turn) return { kind: "goes-on", turn };
  if (!engine.busy || (engine.turn?.forced && !engine.speaking)) return undefined;
  return { kind: "stops", turn: engine.turn };
}
