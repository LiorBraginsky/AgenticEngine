import { z } from "zod";

export const TASKS_LABEL = "tasks";
export const EV_OPEN_TASK = "tasks-open";
export const EV_SHOW_TASKS = "tasks-show";
export const EV_TASKS_CHANGED = "tasks-changed";

const WINDOW_PREFIX = "task-";

export function taskOfWindow(label: string): string | undefined {
  return label.startsWith(WINDOW_PREFIX) ? z.uuid().safeParse(label.slice(WINDOW_PREFIX.length)).data : undefined;
}

const OpenTask = z.object({ taskId: z.uuid().optional() });

export function openedTask(payload: unknown): { taskId?: string | undefined } | undefined {
  return OpenTask.safeParse(payload).data;
}
