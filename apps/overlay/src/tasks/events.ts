import { z } from "zod";

export const TASKS_LABEL = "tasks";
export const EV_OPEN_TASK = "tasks-open";
export const EV_SHOW_TASKS = "tasks-show";
export const EV_TASKS_CHANGED = "tasks-changed";

const OpenTask = z.object({ taskId: z.uuid().optional() });

export function openedTask(payload: unknown): { taskId?: string | undefined } | undefined {
  return OpenTask.safeParse(payload).data;
}
