import { savedMark } from "../memory/index.js";
import type { SessionMessage } from "./provider.js";
import { MEMORY_SECTION_HEADING, REMEMBERED_LABEL } from "./system-prompt.js";

const MEMORY_SECTION_NOTE =
  "(Private notes, for you only: saved in past conversations or earlier in this one. Use them naturally in your reply; " +
  "never quote this list, its numbers or its heading in the text of your reply. " +
  "[saved YYYY-MM] after a note is the month it was saved: a day such as \"tomorrow\" or \"next week\" in it counts from then, not from today. " +
  "If your reply uses any of these notes, end it with their numbers in the brackets ⟦ ⟧, for example ⟦2⟧ or ⟦1,4⟧; " +
  "add no mark when you used none. The mark is removed before the user sees or hears your reply.)";

const MORE_NOTE =
  "(More private notes of the same list, numbered on from it. The same rules hold. Where two notes disagree, trust the one with the later saved month, and within one month the one here.)";

const OPEN = String.raw`(?<![⟦〚])[⟦〚]+([\d,\s]*)`;
const CLOSE = String.raw`(?:[⟧〛]+|(?<=\d)[\p{Pe}\p{Pf}>])`;
const CLOSED_MARK = new RegExp(`${OPEN}${CLOSE}`, "gu");
const MARK_WITH_LEAD = new RegExp(String.raw`(?<![^\S\n])[^\S\n]*${OPEN}(?:${CLOSE}|$)`, "gu");

export function withoutMemoryMarks(text: string): string {
  return text.replace(MARK_WITH_LEAD, (mark: string, _numbers: string, at: number) => {
    const before = text[at - 1];
    const after = text[at + mark.length];
    const glued = before !== undefined && after !== undefined && /[\p{L}\p{N}.!?…]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
    return glued ? " " : "";
  });
}

export function takeMemoryMarks(text: string, factCount: number): { text: string; used: boolean } {
  const clean = withoutMemoryMarks(text).trimEnd();
  return { text: clean, used: markedOrdinals(text, factCount).length > 0 && clean.trim() !== "" };
}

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
      return `${numbered ? stripOrdinal(fact, i + 1) : fact}${m.saved !== undefined ? savedMark(m.saved) : ""}`;
    }),
    conversation: messages.slice(n),
  };
}

function isRemembered(m: SessionMessage): boolean {
  return m.role === "user" && m.content.startsWith(REMEMBERED_LABEL);
}

function stripOrdinal(fact: string, ordinal: number): string {
  const prefix = `${ordinal}. `;
  return fact.startsWith(prefix) ? fact.slice(prefix.length) : fact;
}

export function renderMemorySection(facts: readonly string[], after = 0): string {
  if (facts.length === 0) return "";
  const lines = facts.map((f, i) => `${after + i + 1}. ${f.replace(/\s+/g, " ").trim()}`);
  const heading = after === 0 ? `## ${MEMORY_SECTION_HEADING}\n${MEMORY_SECTION_NOTE}` : `## ${MEMORY_SECTION_HEADING}, continued\n${MORE_NOTE}`;
  return `${heading}\n${lines.join("\n")}`;
}
