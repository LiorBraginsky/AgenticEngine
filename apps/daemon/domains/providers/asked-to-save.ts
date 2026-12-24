import type { SessionMessage } from "./provider.js";
import { sameWords, saidWords, sharedWords } from "./person-words.js";

const ONE_WORD_PARTS_MAX = 2;

export type AutomaticFacts = "on" | "off" | null;

export function unaskedSave(tool: string, input: unknown, said: readonly string[], facts: AutomaticFacts): boolean {
  if (tool !== "memory_remember" || facts !== "off") return false;
  const { request, fact } = (input ?? {}) as Record<string, unknown>;
  if (typeof request !== "string") return true;
  const from = said.filter((message) => saidWords(message, request));
  if (from.length === 0) return true;
  return typeof fact === "string" && isTheMention(request, fact, from);
}

function isTheMention(request: string, fact: string, from: readonly string[]): boolean {
  const { shared, total } = sharedWords(request, fact);
  if (from.every((message) => sameWords(message, request))) return shared > 0;
  const oneWord = !/\s/u.test(request.trim()) && total <= ONE_WORD_PARTS_MAX;
  return !oneWord && shared * 2 > total;
}

export function latestWords(said: string, conversation: readonly SessionMessage[]): string[] {
  const reply = conversation.at(-1);
  const open = reply?.role === "assistant" && !reply.actions?.some((a) => a.tool === "memory_remember" && a.outcome === "done");
  const before = said === "" || !open ? undefined : conversation.findLast((m) => m.role === "user")?.content;
  return before === undefined ? [said] : [said, before];
}
