import type { SpokenLang } from "@agentic/voice-wire";
import type { BridgeTalk } from "./bridge-talk.js";
import type { TurnGate } from "./continuation.js";
import type { ConversationLanguage } from "./conversation-language.js";
import type { VoiceSessionDeps } from "./session-deps.js";
import type { SilenceTimer } from "./silence.js";
import type { TurnTaker } from "./turn-taker.js";

export interface SpokenTurn {
  turnId: string;
  text: string;
  lang: SpokenLang;
  startedAt: number;
}

export interface SpokenTurnPath {
  readonly deps: Pick<VoiceSessionDeps, "bridge" | "trace" | "onHeardLang" | "send">;
  readonly bridge: BridgeTalk;
  readonly gate: TurnGate;
  readonly language: ConversationLanguage;
  readonly silence: SilenceTimer;
  taker(): TurnTaker | undefined;
  spokenLang(heard: SpokenLang): SpokenLang;
  warm(lang: SpokenLang): void;
  hearsWith(lang: SpokenLang): string;
  awaitReply(turnId: string): void;
}

export function answerTurn(turn: SpokenTurn, path: SpokenTurnPath): void {
  const { deps, bridge } = path;
  const { turnId, text, lang, startedAt } = turn;
  path.silence.talked();
  path.gate.spokenFrom(turnId, startedAt);
  path.language.heard(turn, bridge.target !== "claude_code");
  path.warm(path.spokenLang(lang));
  deps.onHeardLang?.(path.spokenLang(lang));
  deps.trace?.record({ kind: "heard", stt: path.hearsWith(lang), lang });
  const answer = deps.bridge?.consumeAnswer?.(text, startedAt) ?? false;
  if (answer || bridge.target === "claude_code") path.taker()?.window.keep(turnId);
  if (answer) return path.taker()?.endReply(turnId);
  if (bridge.target === "claude_code") {
    deps.trace?.record({ kind: "routed", to: "claude-code" });
    bridge.forward(turnId, text, () => path.taker()?.endReply(turnId));
    return;
  }
  path.awaitReply(turnId);
  deps.send({ type: "user_turn", turn_id: turnId, text, lang });
}
