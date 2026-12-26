import { TASK_ANSWERS, TaskAsk, type TaskAnswer } from "@agentic/contracts";
import { z } from "zod";
import { readAnswerNote } from "./model-answer.js";
import type { TaskStep } from "./store.js";

const Scope = z.object({ path: z.string(), ino: z.number() });
export type Scope = z.infer<typeof Scope>;

const Given = z.object({ kind: z.enum(["file", "folder", "internet", "change", "command"]), scope: Scope });
export type Given = z.infer<typeof Given>;

const AskExtras = z.object({
  answers: z.array(z.enum(TASK_ANSWERS)).min(1),
  scope: Scope.nullable(),
  connectorId: z.string().nullable(),
  given: z.array(Given),
});

export interface SavedAsk extends z.infer<typeof AskExtras> {
  ask: TaskAsk;
}

export function writeAsk({ ask, ...extras }: SavedAsk): string {
  return JSON.stringify({ ...ask, ...extras });
}

export function readAsk(raw: string | null): SavedAsk | undefined {
  if (raw === null) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const ask = TaskAsk.safeParse(json);
  const extras = AskExtras.safeParse(json);
  return ask.success && extras.success ? { ask: ask.data, ...extras.data } : undefined;
}

export const isAllowed = (answer: TaskAnswer | null): boolean => answer === "once" || answer === "task" || answer === "always";

export function ownPermission(saved: SavedAsk, answer: TaskAnswer | null): Given[] {
  const { ask, scope } = saved;
  if (scope === null || !isAllowed(answer) || ask.kind === "start" || ask.kind === "connector" || ask.kind === "plan" || ask.kind === "move") return [];
  if (ask.kind !== "file" && answer !== "task") return [];
  return [{ kind: ask.kind, scope }];
}

function isReport(step: TaskStep, i: number, steps: readonly TaskStep[]): boolean {
  if (step.kind !== "model" || steps[i + 1]?.kind === "tool" || readAnswerNote(step.input).problem !== undefined) return false;
  return !steps.slice(i + 1).some((s) => s.kind === "user" && s.answer !== "deny" && s.createdAt < step.createdAt);
}

export function permissionsOf(steps: readonly TaskStep[]): Given[] {
  const sinceReport = steps.slice(steps.findLastIndex(isReport) + 1);
  return sinceReport.flatMap((s) => {
    const saved = readAsk(s.ask);
    return saved === undefined ? [] : [...saved.given, ...ownPermission(saved, s.answer)];
  });
}
