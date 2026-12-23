import type { ModelToolDef } from "../models/index.js";
import type { Action } from "./decide.js";
import type { Prepare } from "./gate.js";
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
  prepare: Prepare;
  run(step: TaskStep, how: ToolRun): Promise<StepText>;
  finished?(step: TaskStep): boolean | Promise<boolean>;
}
