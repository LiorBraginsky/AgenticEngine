import { SpokenLang } from "@agentic/voice-wire";
import type { BridgeTalk } from "./bridge-talk.js";
import type { TurnGate } from "./continuation.js";
import type { ConversationLanguage } from "./conversation-language.js";
import type { Heard } from "./listening.js";
import type { VoiceSessionDeps } from "./session-deps.js";
import type { SilenceTimer } from "./silence.js";
import type { Turns } from "./turn-taker.js";

export interface SpokenTurn {
  turnId: string;
  text: string;
  lang: SpokenLang;
  foreign?: SpokenLang;
  startedAt: number;
  noConsent?: true;
}

export function spokenTurn({ id, startedAt }: { id: string; startedAt: number }, { text, lang, foreign }: Heard, langOf: (text: string) => SpokenLang): SpokenTurn {
  const named = SpokenLang.safeParse(lang);
  return { turnId: id, text, lang: named.success ? named.data : langOf(text), startedAt, ...(foreign ? { foreign } : {}) };
}

export interface SpokenTurnPath {
  readonly deps: Pick<VoiceSessionDeps, "bridge" | "trace" | "onHeardLang" | "send">;
  readonly bridge: BridgeTalk;
  readonly gate: TurnGate;
  readonly language: ConversationLanguage;
  readonly silence: SilenceTimer;
  taker(): Turns | undefined;
  spokenLang(heard: SpokenLang): SpokenLang;
  warm(lang: SpokenLang): void;
  hearsWith(lang: SpokenLang): string;
  awaitReply(turnId: string): void;
  forward(turnId: string, text: string): void;
}

export type Consent = "may-consent" | "no-consent";

export function answerTurn(turn: SpokenTurn, path: SpokenTurnPath, asked: Consent): "answered-question" | "said" {
  const { deps, bridge } = path;
  const { turnId, text, lang, startedAt } = turn;
  const consent = turn.noConsent ? "no-consent" : asked;
  path.silence.talked();
  path.gate.spokenFrom(turnId, consent === "may-consent" ? startedAt : 0);
  path.language.heard(turn, bridge.target === "engine");
  path.warm(path.spokenLang(lang));
  deps.onHeardLang?.(path.spokenLang(lang));
  deps.trace?.record({ kind: "heard", stt: path.hearsWith(lang), lang });
  const answer = consent === "may-consent" && (deps.bridge?.consumeAnswer?.(text, startedAt) ?? false);
  if (answer || bridge.target !== "engine") path.taker()?.window.keep(turnId);
  if (answer) {
    path.taker()?.endReply(turnId);
    return "answered-question";
  }
  if (bridge.target !== "engine") {
    path.forward(turnId, text);
    return "said";
  }
  path.awaitReply(turnId);
  deps.send({ type: "user_turn", turn_id: turnId, text, lang });
  return "said";
}
