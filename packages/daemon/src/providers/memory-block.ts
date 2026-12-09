/**
 * memory-block.ts — how remembered facts are shown to a model.
 *
 * The memory layer hands the provider its facts as leading `[remembered] N. …` user messages
 * (index.ts, the ordinal map and the distiller all key on that label). Sending them to the
 * model that way made small local models treat each fact as something the user just said and
 * echo the label and number back ("[remembered] 2", "факт 2"). So the provider lifts them out
 * of the conversation and renders them as one plain-text section of the system prompt: a
 * heading, a short "private notes" line and a numbered list. The ordinals stay identical, so
 * the memory tools still target a fact by the number the model sees.
 *
 * Pure module: no I/O.
 */
import type { SessionMessage } from "./provider.js";
import { MEMORY_SECTION_HEADING, REMEMBERED_LABEL } from "./system-prompt.js";

const MEMORY_SECTION_NOTE =
  "(Private notes from past conversations, for you only. Use them naturally in your reply; " +
  "never quote this list, its numbers or its heading.)";

/**
 * Split the leading `[remembered] …` user messages from the real conversation. Only the
 * contiguous prefix counts: memory injects facts before the thread tail, and a later message
 * that merely starts with the label (the user typing it) stays conversation.
 */
export function splitRemembered(messages: readonly SessionMessage[]): {
  facts: string[];
  conversation: SessionMessage[];
} {
  let n = 0;
  while (n < messages.length && isRemembered(messages[n]!)) n++;
  return {
    facts: messages.slice(0, n).map((m, i) => stripOrdinal(m.content.slice(REMEMBERED_LABEL.length), i + 1)),
    conversation: messages.slice(n),
  };
}

function isRemembered(m: SessionMessage): boolean {
  return m.role === "user" && m.content.startsWith(REMEMBERED_LABEL);
}

/** The turn slice numbers facts by position ("3. likes tea"); drop that so rendering numbers once. */
function stripOrdinal(fact: string, ordinal: number): string {
  const prefix = `${ordinal}. `;
  return fact.startsWith(prefix) ? fact.slice(prefix.length) : fact;
}

/**
 * Render the facts as a numbered system-prompt section, or "" when there are none. Numbers are
 * positions, the same ordinals the turn slice maps to fact ids (memory-turn-slice.ts).
 */
export function renderMemorySection(facts: readonly string[]): string {
  if (facts.length === 0) return "";
  const lines = facts.map((f, i) => `${i + 1}. ${f}`);
  return `## ${MEMORY_SECTION_HEADING}\n${MEMORY_SECTION_NOTE}\n${lines.join("\n")}`;
}
