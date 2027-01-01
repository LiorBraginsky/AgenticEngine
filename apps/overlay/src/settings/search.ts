import { SETTINGS, type Setting, type SettingId } from "./index-of-settings.js";
import { whereIs } from "./page-list.js";

export interface Found {
  id: string;
  name: string;
  where: string;
  words?: string;
  open?(): void;
}

const wordsOf = (text: string): string[] => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");

const starts = (typed: readonly string[], words: readonly string[]): boolean => typed.every((t) => words.some((w) => w.startsWith(t)));

interface Indexed {
  found: Found;
  name: string[];
  all: string[];
}

function indexed(found: Found): Indexed {
  const name = wordsOf(found.name);
  return { found, name, all: [...name, ...wordsOf(`${found.words ?? ""} ${found.where}`)] };
}

const INDEX = SETTINGS.map(({ page, ...setting }: Setting & { id: SettingId }) => indexed({ ...setting, where: whereIs(page) }));

export function findSettings(text: string, others: readonly Found[] = []): Found[] {
  const typed = wordsOf(text);
  if (typed.length === 0) return [];
  const found = [...INDEX, ...others.map(indexed)].filter(({ all }) => starts(typed, all));
  const named = found.filter(({ name }) => starts(typed, name));
  return [...named, ...found.filter((f) => !named.includes(f))].map((f) => f.found);
}
