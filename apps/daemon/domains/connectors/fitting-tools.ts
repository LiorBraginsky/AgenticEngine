import type { ModelToolDef } from "../models/index.js";

export const CONNECTOR_SHARE = 4;
const MIN_WORD_CHARS = 3;
const NAME_WEIGHT = 100;
const wordsOf = (text: string): Set<string> =>
  new Set((text.match(/\p{Lu}?[\p{Ll}\p{Lo}\p{N}]+|\p{Lu}+/gu) ?? []).map((word) => word.toLowerCase()).filter((word) => word.length >= MIN_WORD_CHARS));

export function fittingTools<T extends { def: ModelToolDef }>(tools: readonly T[], text: string, used: ReadonlySet<string>, maxChars: number): T[] {
  const said = wordsOf(text);
  const shared = (words: string): number => wordsOf(words).intersection(said).size;
  const ranks = new Map(tools.map((tool) => [tool, used.has(tool.def.name) ? Infinity : NAME_WEIGHT * shared(tool.def.name) + shared(tool.def.description)]));
  const rank = (tool: T): number => ranks.get(tool) ?? 0;
  const chosen = new Set<T>();
  let left = maxChars;
  for (const tool of tools.toSorted((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a)))) {
    const chars = JSON.stringify(tool.def).length;
    if (chars > left) continue;
    chosen.add(tool);
    left -= chars;
  }
  return tools.filter((tool) => chosen.has(tool));
}

const MAX_HIDDEN_NAMES = 30;

export function hiddenToolNames(names: readonly string[]): string {
  const more = names.length > MAX_HIDDEN_NAMES ? ` and ${names.length - MAX_HIDDEN_NAMES} more` : "";
  return `The connected services have more tools than you see here: ${names.slice(0, MAX_HIDDEN_NAMES).join(", ")}${more}. They exist, but did not fit.`;
}
