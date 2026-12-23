import type { ModelToolDef } from "../models/index.js";
import type { Action } from "./decide.js";
import type { Prepared } from "./gate.js";
import type { TaskStep } from "./store.js";
import type { StepText } from "./texts.js";

export interface ToolRun {
  action: Action;
  maxChars: number;
  signal: AbortSignal;
}

export interface TaskTool {
  def: ModelToolDef;
  afterCrash: "repeat" | "check" | "leave";
  prepare: (step: TaskStep) => Prepared | { refused: string };
  run: (step: TaskStep, run: ToolRun) => Promise<StepText>;
  finished?: (step: TaskStep) => boolean;
}

export function readCall<T>(schema: { safeParse: (value: unknown) => { data?: T | undefined } }, step: TaskStep): T | undefined {
  try {
    return schema.safeParse(JSON.parse(step.input ?? "null")).data;
  } catch {
    return undefined;
  }
}

export const BAD_CALL = { refused: "The call does not fit this tool. Check its fields and try again." } as const;

export function part(text: string, offset: number, maxChars: number): string {
  const room = Math.max(1, maxChars - 120);
  const shown = text.slice(offset, offset + room);
  const end = offset + shown.length;
  return end < text.length ? `${shown}\n[characters ${offset} to ${end} of ${text.length}; the rest: offset ${end}]` : shown;
}
