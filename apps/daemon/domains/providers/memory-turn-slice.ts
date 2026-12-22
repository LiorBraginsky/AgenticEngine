import { REMEMBERED_LABEL } from "./system-prompt.js";

export function withRememberedIndex(content: string, ordinal: number): string {
  if (!content.startsWith(REMEMBERED_LABEL)) return content;
  return `${REMEMBERED_LABEL}${ordinal}. ${content.slice(REMEMBERED_LABEL.length)}`;
}

export function buildOrdinalMap(injectedFactIds: string[]): Map<number, string> {
  return new Map(injectedFactIds.map((id, i) => [i + 1, id]));
}
