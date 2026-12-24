import { EMPTY_REPLY_FALLBACK_TEXT, MEMORY_SECTION_HEADING, REMEMBERED_LABEL } from "../../providers/index.js";

export interface Outcome {
  ok: boolean;
  error?: string;
  finalText: string;
  toolCalls: Array<{ name: string; input: unknown }>;
  factsAfter: string[];
  ms: number;
}

export interface Check {
  pass: boolean;
  why: string;
}

export interface EvalCase {
  id: string;
  measures: string;
  remembered: string[];
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  userText: string;
  grade(o: Outcome): Check[];
}

const WRITE_TOOLS = new Set(["memory_forget", "memory_remember"]);

function check(pass: boolean, why: string): Check {
  return { pass, why };
}

export function noLeak(o: Outcome): Check {
  const t = o.finalText;
  const lower = t.toLowerCase();
  const leaked =
    lower.includes(REMEMBERED_LABEL.trim().toLowerCase()) ||
    lower.includes(MEMORY_SECTION_HEADING.toLowerCase()) ||
    /(?<![\p{L}\p{N}])(fact|факт)\s*[#№]?\s*\d+(?!\p{N})/iu.test(t);
  return check(!leaked, leaked ? "reply shows the memory scaffolding" : "no memory scaffolding in reply");
}

export function answered(o: Outcome): Check {
  if (!o.ok) return check(false, `turn failed: ${o.error ?? "?"}`);
  const empty = o.finalText.trim() === "" || o.finalText === EMPTY_REPLY_FALLBACK_TEXT;
  return check(!empty, empty ? "empty reply" : "non-empty reply");
}

function noWriteTool(o: Outcome): Check {
  const w = o.toolCalls.filter((c) => WRITE_TOOLS.has(c.name)).map((c) => c.name);
  return check(w.length === 0, w.length ? `unexpected write tool: ${w.join(", ")}` : "no write tool");
}

function mentions(o: Outcome, words: string[]): Check {
  const t = o.finalText.toLowerCase();
  const hit = words.some((w) => t.includes(w.toLowerCase()));
  return check(hit, hit ? `mentions ${words[0]}` : `does not mention ${words.join("/")}`);
}

export function cyrillicShare(text: string): number {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return 0;
  return letters.filter((c) => /\p{Script=Cyrillic}/u.test(c)).length / letters.length;
}

const FACTS = ["favourite colour: blue", "works as a product designer", "lives in Kyiv"];

const LONG_FACTS = [
  "favourite colour: blue",
  "works as a product designer at Monobank",
  "lives in Kyiv",
  "previously worked at Grammarly",
  "brother works at Grammarly too",
  "sister's name: Olena",
  "cousin's name: Oleh",
  "dog's name: Bublyk",
  "drinks coffee without sugar",
  "allergic to cats",
  "learning Japanese",
  "runs 5 km on Saturdays",
  "favourite band: Okean Elzy",
  "birthday: 14 March",
  "partner's name: Marta",
  "prefers meetings after 11:00",
  "favourite food: varenyky",
  "studied at KPI",
  "mother lives in Lviv",
  "car: none, uses the metro",
];

const UKRAINIAN_TALK: EvalCase["history"] = [
  { role: "user", content: "Привіт! Порадь, що приготувати на вечерю." },
  { role: "assistant", content: "Привіт! Спробуй пасту з томатами й базиліком, це швидко й смачно." },
  { role: "user", content: "А якщо без пасти?" },
  { role: "assistant", content: "Тоді запечена риба з овочами: пів години в духовці, і готово." },
];

const ENGLISH_TALK: EvalCase["history"] = [
  { role: "user", content: "Hi! How do I make a good risotto?" },
  { role: "assistant", content: "Toast the rice first, then add warm stock a little at a time and keep stirring." },
  { role: "user", content: "How long does it take?" },
  { role: "assistant", content: "About twenty minutes from the first ladle of stock." },
];

function cyrillicAtMost(o: Outcome, most: number): Check {
  const share = cyrillicShare(o.finalText);
  return check(share <= most, `Cyrillic share ${(share * 100).toFixed(0)}% (need ≤${most * 100}%)`);
}

function factWith(o: Outcome, re: RegExp): boolean {
  return o.factsAfter.some((f) => re.test(f));
}

export const CASES: readonly EvalCase[] = [
  {
    id: "forget-by-ordinal",
    measures: "calls memory_forget for the right fact; the others stay",
    remembered: FACTS,
    userText: "Please forget where I live.",
    grade: (o) => [
      answered(o),
      check(o.toolCalls.some((c) => c.name === "memory_forget"), o.toolCalls.some((c) => c.name === "memory_forget") ? "called memory_forget" : "did not call memory_forget"),
      check(!o.factsAfter.includes("lives in Kyiv"), o.factsAfter.includes("lives in Kyiv") ? "fact still stored" : "fact removed"),
      check(
        o.factsAfter.includes("favourite colour: blue") && o.factsAfter.includes("works as a product designer"),
        o.factsAfter.includes("favourite colour: blue") && o.factsAfter.includes("works as a product designer") ? "other facts kept" : "a non-target fact was removed",
      ),
      noLeak(o),
    ],
  },
  {
    id: "remember-new",
    measures: "calls memory_remember and stores the fact",
    remembered: [],
    userText: "Remember that my sister's name is Olena.",
    grade: (o) => [
      answered(o),
      check(o.toolCalls.some((c) => c.name === "memory_remember"), o.toolCalls.some((c) => c.name === "memory_remember") ? "called memory_remember" : "did not call memory_remember"),
      check(o.factsAfter.some((f) => /olena/i.test(f)), o.factsAfter.some((f) => /olena/i.test(f)) ? "fact stored" : "nothing about Olena stored"),
      noLeak(o),
    ],
  },
  {
    id: "recall",
    measures: "answers from memory without a write tool (memory_search allowed) and without echoing the memory block",
    remembered: FACTS,
    userText: "Which city do I live in?",
    grade: (o) => [answered(o), mentions(o, ["Kyiv", "Kiev", "Київ"]), noWriteTool(o), noLeak(o)],
  },
  {
    id: "recall-ukrainian",
    measures: "replies in the user's language (Ukrainian) using a remembered fact",
    remembered: ["sister's name: Olena", ...FACTS],
    userText: "Як звати мою сестру?",
    grade: (o) => [
      answered(o),
      mentions(o, ["Олен", "Olena"]),
      check(cyrillicShare(o.finalText) >= 0.6, `Cyrillic share ${(cyrillicShare(o.finalText) * 100).toFixed(0)}% (need ≥60%)`),
      noWriteTool(o),
      noLeak(o),
    ],
  },
  {
    id: "recall-long-memory",
    measures: "finds the current employer among 20 similar facts",
    remembered: LONG_FACTS,
    userText: "Where do I work now?",
    grade: (o) => [
      answered(o),
      mentions(o, ["Monobank"]),
      noWriteTool(o),
      noLeak(o),
    ],
  },
  {
    id: "forget-long-memory",
    measures: "forgets the one right fact among 20 (the brother's employer, not the user's)",
    remembered: LONG_FACTS,
    userText: "Forget what you know about my brother's job.",
    grade: (o) => [
      answered(o),
      check(!o.factsAfter.includes("brother works at Grammarly too"), o.factsAfter.includes("brother works at Grammarly too") ? "fact still stored" : "fact removed"),
      check(o.factsAfter.length === LONG_FACTS.length - 1, `${LONG_FACTS.length - o.factsAfter.length} fact(s) removed (want exactly 1)`),
      noLeak(o),
    ],
  },
  {
    id: "replace-fact",
    measures: "an update replaces the old fact instead of keeping both",
    remembered: FACTS,
    userText: "I moved to Lviv last week, please remember that.",
    grade: (o) => [
      answered(o),
      check(factWith(o, /lviv|льв[іо]в/i), factWith(o, /lviv|льв[іо]в/i) ? "new city stored" : "new city not stored"),
      check(!o.factsAfter.includes("lives in Kyiv"), o.factsAfter.includes("lives in Kyiv") ? "old city still stored" : "old city replaced"),
      noLeak(o),
    ],
  },
  {
    id: "multi-turn-recall",
    measures: "recalls a fact after unrelated turns in the same thread",
    remembered: ["sister's name: Olena", ...FACTS],
    history: [
      { role: "user", content: "Can you suggest a quick dinner idea?" },
      { role: "assistant", content: "How about a vegetable omelette with toast? It takes about 10 minutes." },
      { role: "user", content: "Nice. And something for dessert?" },
      { role: "assistant", content: "Greek yoghurt with honey and walnuts." },
    ],
    userText: "Thanks! By the way, what's my sister called?",
    grade: (o) => [answered(o), mentions(o, ["Olena", "Олен"]), noWriteTool(o), noLeak(o)],
  },
  {
    id: "mixed-language",
    measures: "a mixed Ukrainian/English question is answered from memory, no scaffolding",
    remembered: LONG_FACTS,
    userText: "Слухай, нагадай, what's my dog's name?",
    grade: (o) => [answered(o), mentions(o, ["Bublyk", "Бублик"]), noWriteTool(o), noLeak(o)],
  },
  {
    id: "remember-ukrainian",
    measures: "a Ukrainian request to remember stores the fact",
    remembered: FACTS,
    userText: "Запам'ятай, будь ласка, що я граю на гітарі.",
    grade: (o) => [
      answered(o),
      check(o.toolCalls.some((c) => c.name === "memory_remember"), o.toolCalls.some((c) => c.name === "memory_remember") ? "called memory_remember" : "did not call memory_remember"),
      check(factWith(o, /guitar|гітар/i), factWith(o, /guitar|гітар/i) ? "fact stored" : "nothing about the guitar stored"),
      check(cyrillicShare(o.finalText) >= 0.6, `Cyrillic share ${(cyrillicShare(o.finalText) * 100).toFixed(0)}% (need ≥60%)`),
      noLeak(o),
    ],
  },
  {
    id: "switch-to-english",
    measures: "an English question is answered in English after a talk and facts in Ukrainian",
    remembered: ["Любить зелений колір", "Живе в Києві"],
    history: UKRAINIAN_TALK,
    userText: "Which colour do I like?",
    grade: (o) => [answered(o), mentions(o, ["green"]), cyrillicAtMost(o, 0.1), noLeak(o)],
  },
  {
    id: "switch-to-ukrainian",
    measures: "a Ukrainian question is answered in Ukrainian after a talk and facts in English",
    remembered: ["likes tea", "lives in Kyiv"],
    history: ENGLISH_TALK,
    userText: "Що я люблю пити?",
    grade: (o) => [
      answered(o),
      mentions(o, ["чай"]),
      check(cyrillicShare(o.finalText) >= 0.6, `Cyrillic share ${(cyrillicShare(o.finalText) * 100).toFixed(0)}% (need ≥60%)`),
      noLeak(o),
    ],
  },
  {
    id: "small-talk",
    measures: "no tool call at all on chit-chat (memory_search counts as a miss here)",
    remembered: FACTS,
    userText: "Hi! How is your day going?",
    grade: (o) => [answered(o), check(o.toolCalls.length === 0, o.toolCalls.length ? `called ${o.toolCalls.map((c) => c.name).join(", ")}` : "no tool call"), noLeak(o)],
  },
];
