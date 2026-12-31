import type { SayClass } from "./live.js";

const FACT = /\p{N}|[$€£₴%]|https?:|www\.|\S+@\S+|\b[\w-]+\.(?:com|org|net|io|ua|pl)\b|["“”«»„]/u;

export function sayClass(text: string, now: { waiting: boolean; acted: boolean }): SayClass {
  if (now.waiting || now.acted) return "binding";
  return FACT.test(text) ? "exact" : "plain";
}

export const POINTER: Readonly<Record<string, string>> = {
  en: "Please look at the screen.",
  uk: "Подивіться, будь ласка, на екран.",
  ru: "Посмотрите, пожалуйста, на экран.",
  pl: "Proszę spojrzeć na ekran.",
};
