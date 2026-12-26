import type { Heard } from "./listening.js";
import { TURN } from "./turn-timing.js";

export async function silenceThatEnds(turnDone: Promise<number>, stt: Promise<Heard> | undefined): Promise<number> {
  const prob = await turnDone;
  if (prob < TURN.TURN_DONE) return prob >= TURN.UNSURE_PROB ? TURN.UNSURE_SILENCE_S : TURN.DOUBT_SILENCE_S;
  const text = await stt?.then((r) => r.text, () => "");
  return text !== undefined && isMixedScript(text) ? TURN.UNSURE_SILENCE_S : 0;
}

export function isMixedScript(text: string): boolean {
  return /\p{Script=Latin}{2,}/u.test(text) && /\p{Script=Cyrillic}{2,}/u.test(text);
}
