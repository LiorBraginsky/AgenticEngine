import { whyNoTasks, type TaskRow } from "@agentic/contracts";
import { modelRows, type ModelRow } from "./model-service.js";
import type { SettingsView } from "./types.js";

const count = (n: number): string => `${n} ${n === 1 ? "task" : "tasks"} now`;

export const isWorking = (t: TaskRow): boolean => t.status === "working";
export const workingOn = (tasks: readonly TaskRow[], ref: string): number => tasks.filter((t) => isWorking(t) && t.model?.ref === ref).length;
export const workText = (tasks: readonly TaskRow[], ref: string): string | undefined => {
  const n = workingOn(tasks, ref);
  return n === 0 ? undefined : count(n);
};

export function stateText(view: SettingsView, m: ModelRow, tasks: readonly TaskRow[]): string {
  const n = workingOn(tasks, m.ref);
  if (m.paused === true) return n === 0 ? "Paused" : `Paused after ${n === 1 ? "this task" : "these tasks"}`;
  const remembers = !m.inUse && view.settings.models.memory === m.ref;
  return [m.inUse ? "Answers you" : "", remembers ? "Remembers" : "", n === 0 ? "" : count(n)].filter((t) => t !== "").join(" · ");
}

export const doTasks = (view: SettingsView): ModelRow[] => modelRows(view).filter((m) => whyNoTasks(m) === undefined && m.problem === undefined);

export interface TasksNow {
  name: string;
  place?: string;
  problem?: string;
}

export function tasksNow(view: SettingsView, tasks: readonly TaskRow[]): TasksNow {
  const able = doTasks(view);
  const working = tasks.filter(isWorking).length;
  const place = working === 0 ? {} : { place: `${working} working now` };
  const [first] = able;
  if (first !== undefined) return { name: able.length === 1 ? first.name : `${able.length} models`, ...place };
  if (modelRows(view).length === 0) return { name: "No model yet", ...place };
  return { name: "No model for tasks", problem: "Add a model or resume one", ...place };
}
