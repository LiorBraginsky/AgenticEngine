import { saidWords } from "./person-words.js";

export type AutomaticFacts = "on" | "off" | null;

export function unaskedSave(tool: string, input: unknown, said: string, facts: AutomaticFacts): boolean {
  if (tool !== "memory_remember" || facts !== "off") return false;
  const { request, fact } = (input ?? {}) as Record<string, unknown>;
  if (typeof request !== "string" || !saidWords(said, request)) return true;
  return typeof fact === "string" && saidWords(fact, request);
}
