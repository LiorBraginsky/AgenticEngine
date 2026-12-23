import type { ModelToolDef } from "../models/index.js";
import type { Action } from "./decide.js";
import type { Prepare } from "./gate.js";
import type { Task, TaskStep } from "./store.js";
import type { StepText } from "./texts.js";

export interface TaskToolCall {
  task: Task;
  step: TaskStep;
  action: Action;
  input: unknown;
  maxChars: number;
  signal: AbortSignal;
}

export type TaskTool = {
  def: ModelToolDef;
  prepare: Prepare;
  run(call: TaskToolCall): Promise<StepText>;
} & ({ afterCrash: "repeat" | "never" } | { afterCrash: "check"; targetChanged(call: TaskToolCall): Promise<StepText> });
