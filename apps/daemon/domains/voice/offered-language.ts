import type { ReplyLang, SpokenLang } from "@agentic/voice-wire";
import type { ConversationLanguage, TurnLanguage } from "./conversation-language.js";

export function languageOfTurn(turnId: string, language: ConversationLanguage, { replyLang, added }: { replyLang: ReplyLang; added: readonly SpokenLang[] | undefined }): TurnLanguage | undefined {
  const turn = language.ofTurn(turnId, added);
  if (replyLang === "auto") return turn;
  return turn?.add && { conversation: replyLang, offer: undefined, add: turn.add };
}
