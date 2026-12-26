import type { Heard } from "./listening.js";
import { TURN } from "./turn-timing.js";

export function whenItMayEnd(turnDone: Promise<number>, stt: Promise<Heard> | undefined, afterSilence: (seconds: number) => void): Promise<void> {
  return turnDone.then(
    (prob) => {
      if (prob < TURN.TURN_DONE) return afterSilence(prob >= TURN.UNSURE_PROB ? TURN.UNSURE_SILENCE_S : TURN.DOUBT_SILENCE_S);
      if (!stt) return afterSilence(0);
      return stt.then(
        (r) => afterSilence(isMixedScript(r.text) ? TURN.UNSURE_SILENCE_S : 0),
        () => afterSilence(0),
      );
    },
    () => undefined,
  );
}

export function isMixedScript(text: string): boolean {
  return /\p{Script=Latin}{2,}/u.test(text) && /\p{Script=Cyrillic}{2,}/u.test(text);
}
