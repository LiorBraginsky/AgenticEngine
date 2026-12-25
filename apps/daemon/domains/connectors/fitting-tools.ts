import type { ModelToolDef } from "../models/index.js";

export const CONNECTOR_SHARE = 4;
const MIN_WORD_CHARS = 3;
const NAME_WEIGHT = 100;
const wordsOf = (text: string): Set<string> =>
  new Set((text.match(/\p{Lu}?[\p{Ll}\p{Lo}\p{N}]+|\p{Lu}+/gu) ?? []).map((word) => word.toLowerCase()).filter((word) => word.length >= MIN_WORD_CHARS));

const connectorOf = (toolName: string): string => toolName.split("__", 1)[0]!;

function inTurns<T>(items: readonly T[], nameOf: (item: T) => string): T[] {
  const ofConnector = Map.groupBy(items, (item) => connectorOf(nameOf(item)));
  const places = new Map([...ofConnector.values()].flatMap((own) => own.map((item, place) => [item, place] as const)));
  return items.toSorted((a, b) => places.get(a)! - places.get(b)!);
}

export function fittingTools<T extends { def: ModelToolDef }>(tools: readonly T[], text: string, used: ReadonlySet<string>, maxChars: number, maxTools = Infinity): T[] {
  const said = wordsOf(text);
  const shared = (words: string): number => wordsOf(words).intersection(said).size;
  const ranks = new Map(tools.map((tool) => [tool, used.has(tool.def.name) ? Infinity : NAME_WEIGHT * shared(tool.def.name) + shared(tool.def.description)]));
  const rank = (tool: T): number => ranks.get(tool) ?? 0;
  const best = tools.toSorted((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a)));
  const chosen = new Set<T>();
  let left = maxChars;
  const take = (from: readonly T[], keepChars: number, most: number): void => {
    for (const tool of from) {
      if (chosen.size >= most) return;
      const chars = JSON.stringify(tool.def).length;
      if (chosen.has(tool) || chars > left - keepChars) continue;
      chosen.add(tool);
      left -= chars;
    }
  };
  const othersMeant = best.some((tool) => !used.has(tool.def.name) && rank(tool) >= NAME_WEIGHT);
  take(best.filter((tool) => used.has(tool.def.name)), othersMeant ? maxChars / 4 : 0, othersMeant ? (maxTools * 3) / 4 : maxTools);
  take(best.filter((tool) => rank(tool) > 0), maxChars / 2, maxTools / 2);
  take(inTurns(best, (tool) => tool.def.name), 0, maxTools);
  return tools.filter((tool) => chosen.has(tool));
}

const MAX_HIDDEN_NAMES = 30;

export function hiddenToolNames(names: readonly string[]): string {
  const shown = inTurns(names, (name) => name).slice(0, MAX_HIDDEN_NAMES);
  const more = names.length > shown.length ? ` and ${names.length - shown.length} more, of these services: ${[...new Set(names.map(connectorOf))].join(", ")}` : "";
  return `The connected services have more tools than you see here: ${shown.join(", ")}${more}. They exist, but did not fit.`;
}
