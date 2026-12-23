import type { TaskAsk, TaskCard } from "@agentic/contracts";
import { readAsk } from "./saved.js";
import type { TaskStep } from "./store.js";

const HIDDEN_IN_TEXT = /(?![\n\t]|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)[\u200D\uFE0F])[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\u2028\u2029\u2800\u{1D159}]/gu;
const HIDDEN_IN_NAME = /(?! )[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Z}\u2800\u{1D159}]/gu;
const HIDDEN_IN_ARGUMENT = /(?![\n\t ])[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Z}\u2800\u{1D159}]/gu;
const VISIBLE = "\uFFFD";

const text = (s: string): string => s.replace(HIDDEN_IN_TEXT, VISIBLE);
const name = (s: string): string => s.replace(HIDDEN_IN_NAME, VISIBLE);
const argument = (s: string): string => s.replace(HIDDEN_IN_ARGUMENT, VISIBLE);
const exact = <T extends { text: string }>(value: T): T => ({ ...value, text: text(value.text) });

function shown(ask: TaskAsk): TaskAsk {
  switch (ask.kind) {
    case "start":
      return { ...ask, text: text(ask.text), folder: ask.folder === null ? null : name(ask.folder) };
    case "file":
      return { ...ask, path: name(ask.path), content: exact(ask.content) };
    case "folder":
      return { ...ask, path: name(ask.path) };
    case "internet":
      return { ...ask, folder: name(ask.folder) };
    case "connector":
      return { ...ask, connector: name(ask.connector), tool: name(ask.tool), input: exact(ask.input) };
    case "change":
      return { ...ask, path: name(ask.path), folder: name(ask.folder), diff: exact(ask.diff) };
    case "command":
      return { ...ask, argv: ask.argv.map(argument), folder: name(ask.folder), cwd: name(ask.cwd) };
  }
}

export function cardOf(steps: readonly TaskStep[]): TaskCard | null {
  const step = steps.find((s) => s.status === "waiting" && s.answer === null);
  const saved = readAsk(step?.ask ?? null);
  if (step === undefined || saved === undefined || step.askHash === null) return null;
  return { n: step.n, hash: step.askHash, answers: saved.answers, ask: shown(saved.ask) };
}
