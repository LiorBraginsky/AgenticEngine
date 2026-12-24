import type { SessionMessage } from "./provider.js";
import { sameWords, saidWords, sharedWords } from "./person-words.js";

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
  return /\S\s+\S/u.test(request.trim()) && shared * 2 > total;
}

export function latestWords(said: string, conversation: readonly SessionMessage[]): string[] {
  const served = conversation.at(-1)?.actions?.some((a) => a.tool === "memory_remember" && a.outcome === "done") === true;
  const before = said === "" || served ? undefined : conversation.findLast((m) => m.role === "user")?.content;
  return before === undefined ? [said] : [said, before];
}
