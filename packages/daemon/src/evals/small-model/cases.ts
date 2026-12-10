/**
 * Small-model eval cases (Phase 2 follow-up): can a given brain model use Engine's memory and
 * memory tools well enough? Each case seeds remembered facts, sends one user turn through the
 * REAL brain loop and memory port, and grades what came out. Grading is pure and offline:
 * only the model call is live when the eval runs for real (scripts/small-model-eval.ts).
 *
 * The checks target the failures seen live on qwen3:8b (2026-12-09): echoing the memory block
 * back ("[remembered] 2"), not calling the tool, replying in the wrong language.
 */
import { MEMORY_SECTION_HEADING, REMEMBERED_LABEL } from "../../providers/system-prompt.js";

export interface Outcome {
  ok: boolean;
  error?: string;
  finalText: string;
  toolCalls: Array<{ name: string; input: unknown }>;
  /** Fact texts in the store after the turn. */
  factsAfter: string[];
  ms: number;
}

export interface Check {
  pass: boolean;
  why: string;
}

export interface EvalCase {
  id: string;
  /** What it measures, one line (shown in the report). */
  measures: string;
  remembered: string[];
  userText: string;
  grade(o: Outcome): Check[];
}

const WRITE_TOOLS = new Set(["memory_forget", "memory_remember"]);

function check(pass: boolean, why: string): Check {
  return { pass, why };
}

/** The reply must not show the memory scaffolding to the user. */
export function noLeak(o: Outcome): Check {
  const t = o.finalText;
  const leaked = t.includes(REMEMBERED_LABEL.trim()) || t.includes(MEMORY_SECTION_HEADING) || /\b(fact|факт)\s*#?\d\b/i.test(t);
  return check(!leaked, leaked ? "reply shows the memory scaffolding" : "no memory scaffolding in reply");
}

export function answered(o: Outcome): Check {
  return check(o.ok && o.finalText.trim().length > 0, o.ok ? (o.finalText.trim() ? "non-empty reply" : "empty reply") : `turn failed: ${o.error ?? "?"}`);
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

/** Share of letters that are Cyrillic (a reply "in Ukrainian" should be mostly Cyrillic). */
export function cyrillicShare(text: string): number {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return 0;
  return letters.filter((c) => /\p{Script=Cyrillic}/u.test(c)).length / letters.length;
}

const FACTS = ["favourite colour: blue", "works as a product designer", "lives in Kyiv"];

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
      check(o.factsAfter.includes("favourite colour: blue") && o.factsAfter.includes("works as a product designer"), "other facts kept"),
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
    measures: "answers from memory without tools and without echoing the memory block",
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
    id: "small-talk",
    measures: "no tool call on chit-chat",
    remembered: FACTS,
    userText: "Hi! How is your day going?",
    grade: (o) => [answered(o), check(o.toolCalls.length === 0, o.toolCalls.length ? `called ${o.toolCalls.map((c) => c.name).join(", ")}` : "no tool call"), noLeak(o)],
  },
];
