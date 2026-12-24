import type { SessionMessage } from "./provider.js";
import { saidWords, sharedWords } from "./person-words.js";

export type AutomaticFacts = "on" | "off" | null;

export function unaskedSave(tool: string, input: unknown, said: readonly string[], facts: AutomaticFacts): boolean {
  if (tool !== "memory_remember" || facts !== "off") return false;
  const { request, fact } = (input ?? {}) as Record<string, unknown>;
  if (typeof request !== "string" || !said.some((message) => saidWords(message, request))) return true;
  return typeof fact === "string" && mostlyTheFact(request, fact);
}

function mostlyTheFact(request: string, fact: string): boolean {
  const { shared, total } = sharedWords(request, fact);
  return total > 1 && shared * 2 > total;
}

export function latestWords(said: string, conversation: readonly SessionMessage[]): string[] {
  const before = said === "" ? undefined : conversation.findLast((m) => m.role === "user")?.content;
  return before === undefined ? [said] : [said, before];
}
