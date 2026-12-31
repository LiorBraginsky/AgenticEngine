import type { ModelToolDef } from "../models/index.js";
import type { Prepared, Refused } from "./gate.js";
import type { TaskStep } from "./store.js";
import type { StepText } from "./texts.js";

export interface ToolRun extends Prepared {
  maxChars: number;
  signal: AbortSignal;
}

export interface TaskTool {
  def: ModelToolDef;
  afterCrash: "repeat" | "check" | "leave";
  prepare: (step: TaskStep) => Prepared | Refused | Promise<Prepared | Refused>;
  run: (step: TaskStep, run: ToolRun) => Promise<StepText>;
  finished?: (step: TaskStep) => boolean | Promise<boolean>;
  opensFolder?: (step: TaskStep) => string | undefined;
}

export function readCall<T>(schema: { safeParse: (value: unknown) => { data?: T | undefined } }, step: Pick<TaskStep, "input">): T | undefined {
  try {
    return schema.safeParse(JSON.parse(step.input ?? "null")).data;
  } catch {
    return undefined;
  }
}

const FAILURES: Readonly<Record<string, string>> = {
  EACCES: "The system does not allow this here.",
  EPERM: "The system does not allow this here.",
  EROFS: "This disk can only be read.",
  ENOSPC: "The disk is full.",
  ENAMETOOLONG: "This name is too long.",
};

function failureText(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== "string") throw err;
  return FAILURES[code] ?? `The system could not do this (${code}).`;
}

export function withFailuresInWords(tool: TaskTool): TaskTool {
  const { prepare, run, finished } = tool;
  return {
    ...tool,
    prepare: (step) => {
      const refused = (err: unknown): Refused => ({ refused: failureText(err) });
      try {
        const prepared = prepare(step);
        return prepared instanceof Promise ? prepared.catch(refused) : prepared;
      } catch (err) {
        return refused(err);
      }
    },
    run: async (step, options) => {
      try {
        return await run(step, options);
      } catch (err) {
        return { text: failureText(err) };
      }
    },
    ...(finished === undefined
      ? {}
      : {
          finished: async (step) => {
            try {
              return await finished(step);
            } catch (err) {
              failureText(err);
              return false;
            }
          },
        }),
  };
}

export const BAD_CALL = { refused: "The call does not fit this tool. Check its fields and try again." } as const;

export function part(text: string, offset: number, maxChars: number): string {
  const room = Math.max(1, maxChars - 120);
  const shown = text.slice(offset, offset + room);
  const end = offset + shown.length;
  return end < text.length ? `${shown}\n[characters ${offset} to ${end} of ${text.length}; the rest: offset ${end}]` : shown;
}
