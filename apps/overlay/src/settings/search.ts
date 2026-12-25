import { SETTINGS, type Setting, type SettingId } from "./index-of-settings.js";
import { whereIs } from "./page-list.js";

export type Found = Setting & { id: SettingId };

const wordsOf = (text: string): string[] => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");

const starts = (typed: readonly string[], words: readonly string[]): boolean => typed.every((t) => words.some((w) => w.startsWith(t)));

const INDEX = SETTINGS.map((setting: Found) => {
  const name = wordsOf(setting.name);
  return { setting, name, all: [...name, ...wordsOf(`${setting.words ?? ""} ${whereIs(setting.page)}`)] };
});

export function findSettings(text: string): Found[] {
  const typed = wordsOf(text);
  if (typed.length === 0) return [];
  const found = INDEX.filter(({ all }) => starts(typed, all));
  const named = found.filter(({ name }) => starts(typed, name));
  return [...named, ...found.filter((f) => !named.includes(f))].map(({ setting }) => setting);
}
