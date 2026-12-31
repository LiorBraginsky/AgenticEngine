import { VISIBLE_MARK, visibleName, visibleText, type TaskAsk, type TaskCard } from "@agentic/contracts";
import { readAsk } from "./saved.js";
import type { TaskStep } from "./store.js";

const HIDDEN_IN_ARGUMENT = /(?![\n\t ])[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Z}\u2800\u{1D159}]/gu;

export { visibleName, visibleText };
const argument = (s: string): string => s.replace(HIDDEN_IN_ARGUMENT, VISIBLE_MARK);
const exact = <T extends { text: string }>(value: T): T => ({ ...value, text: visibleText(value.text) });

function shown(ask: TaskAsk): TaskAsk {
  switch (ask.kind) {
    case "start":
      return { ...ask, text: visibleText(ask.text), folder: ask.folder === null ? null : visibleName(ask.folder) };
    case "file":
      return { ...ask, path: visibleName(ask.path), content: exact(ask.content) };
    case "folder":
      return { ...ask, path: visibleName(ask.path) };
    case "internet":
      return { ...ask, folder: visibleName(ask.folder) };
    case "connector":
      return { ...ask, connector: visibleName(ask.connector), tool: visibleName(ask.tool), input: exact(ask.input) };
    case "change":
      return { ...ask, path: visibleName(ask.path), folder: visibleName(ask.folder), diff: exact(ask.diff) };
    case "command":
      return { ...ask, argv: ask.argv.map(argument), folder: visibleName(ask.folder), cwd: visibleName(ask.cwd) };
    case "plan":
      return { ...ask, plan: visibleName(ask.plan) };
    case "move":
      return { ...ask, to: visibleName(ask.to) };
  }
}

export function cardOf(steps: readonly TaskStep[]): TaskCard | null {
  const step = steps.find((s) => s.status === "waiting" && s.answer === null);
  const saved = readAsk(step?.ask ?? null);
  if (step === undefined || saved === undefined || step.askHash === null) return null;
  return { n: step.n, hash: step.askHash, answers: saved.answers, ask: shown(saved.ask) };
}
