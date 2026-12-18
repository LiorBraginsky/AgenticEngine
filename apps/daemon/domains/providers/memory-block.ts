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
  "never quote this list, its numbers or its heading in the text of your reply. " +
  "If your reply uses any of these notes, end it with their numbers in the brackets ⟦ ⟧, for example ⟦2⟧ or ⟦1,4⟧; " +
  "add no mark when you used none. The mark is removed before the user sees or hears your reply.)";

/** A mark holds only numbers: ⟦2⟧, ⟦1, 4⟧. Any other use of the brackets is the reply's own text. */
const CLOSED_MARK = /⟦([\d,\s]*)⟧/g;
/** A mark with the spaces before it on its line; at the very end it may still be open (streaming, or cut). */
const MARK_WITH_LEAD = /(?<![^\S\n])[^\S\n]*⟦[\d,\s]*(?:⟧|$)/g;

/** Text without the model's ⟦n⟧ marks. A mark glued between two sentences or words leaves one space. */
export function withoutMemoryMarks(text: string): string {
  return text.replace(MARK_WITH_LEAD, (mark: string, at: number) => {
    const before = text[at - 1];
    const after = text[at + mark.length];
    const glued = before !== undefined && after !== undefined && /[\p{L}\p{N}.!?…]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
    return glued ? " " : "";
  });
}

/**
 * The model ends a reply with ⟦n⟧ when it used remembered facts (the note above asks for it).
 * Returns the reply without any marks, and whether a mark named a fact that was shown this
 * turn (1..factCount) on a reply that has text. The model saying so is the only exact signal:
 * facts are injected on every turn whether or not they bear on the question.
 */
export function takeMemoryMarks(text: string, factCount: number): { text: string; used: boolean } {
  const clean = withoutMemoryMarks(text).trimEnd();
  return { text: clean, used: markedOrdinals(text, factCount).length > 0 && clean.trim() !== "" };
}

/** The ordinals the marks of `text` name among the facts shown (1..factCount): each once, in the order first named. */
export function markedOrdinals(text: string, factCount: number): number[] {
  const named = new Set<number>();
  for (const mark of text.matchAll(CLOSED_MARK)) {
    for (const n of mark[1]!.match(/\d+/g) ?? []) {
      const ordinal = Number(n);
      if (ordinal >= 1 && ordinal <= factCount) named.add(ordinal);
    }
  }
  return [...named];
}

/**
 * Split the first `count` messages, the facts memory injected this turn, from the real
 * conversation. The count comes from memory (index.ts), never from the label alone, so a
 * message in the thread tail that the user typed starting with the label stays conversation.
 * `numbered`: the turn slice prefixed each fact with its ordinal ("3. "), which is stripped
 * here so rendering numbers once.
 */
export function splitRemembered(
  messages: readonly SessionMessage[],
  count: number,
  numbered: boolean,
): { facts: string[]; conversation: SessionMessage[] } {
  let n = 0;
  while (n < count && n < messages.length && isRemembered(messages[n]!)) n++;
  return {
    facts: messages.slice(0, n).map((m, i) => {
      const fact = m.content.slice(REMEMBERED_LABEL.length);
      return numbered ? stripOrdinal(fact, i + 1) : fact;
    }),
    conversation: messages.slice(n),
  };
}

function isRemembered(m: SessionMessage): boolean {
  return m.role === "user" && m.content.startsWith(REMEMBERED_LABEL);
}

/** The turn slice numbers facts by position ("3. likes tea"); drop that number. */
function stripOrdinal(fact: string, ordinal: number): string {
  const prefix = `${ordinal}. `;
  return fact.startsWith(prefix) ? fact.slice(prefix.length) : fact;
}

/**
 * Render the facts as a numbered system-prompt section, or "" when there are none. Numbers are
 * positions, the same ordinals the turn slice maps to fact ids (memory-turn-slice.ts). Each
 * fact is put on one line, so stored text cannot open a section of its own; forget matching
 * collapses whitespace too (normalizeFactText), so the model can still quote it.
 */
export function renderMemorySection(facts: readonly string[]): string {
  if (facts.length === 0) return "";
  const lines = facts.map((f, i) => `${i + 1}. ${f.replace(/\s+/g, " ").trim()}`);
  return `## ${MEMORY_SECTION_HEADING}\n${MEMORY_SECTION_NOTE}\n${lines.join("\n")}`;
}
