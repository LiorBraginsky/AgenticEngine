import type { Whose } from "./known-voice.js";
import type { Verdict } from "./said-to-engine.js";

export interface HeardTurn {
  whose: Whose;
  questionWaiting: boolean;
  verdict?: Verdict;
}

export type Judgement = "answer" | "ask" | "skip";

export function judgeTurn({ whose, questionWaiting, verdict }: HeardTurn): Judgement {
  if (whose !== "other") return "answer";
  if (questionWaiting || verdict === "others") return "skip";
  return verdict === undefined ? "ask" : "answer";
}
