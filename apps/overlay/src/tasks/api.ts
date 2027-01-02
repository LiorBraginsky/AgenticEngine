import type { TaskAnswerRequest, TaskRow, TasksReply, TaskViewReply, ThinkingLevel } from "@agentic/contracts";
import { parseReply } from "@agentic/daemon-client";
import { clientOf, reached, refusalBody, timeoutOf, type SettingsApiDeps } from "../settings/api.js";

export type TasksApiDeps = SettingsApiDeps;

export type TasksLoad = { kind: "ok"; reply: TasksReply } | { kind: "off" } | { kind: "unreachable" };
export type TaskLoad = { kind: "ok"; reply: TaskViewReply } | { kind: "gone" } | { kind: "unreachable" };
export type AnswerResult = { kind: "ok"; task: TaskRow } | { kind: "changed" } | { kind: "gone" } | { kind: "failed" };

export interface TasksApi {
  load(): Promise<TasksLoad>;
  answer(taskId: string, answer: TaskAnswerRequest): Promise<AnswerResult>;
  stop(taskId: string): Promise<boolean>;
  view(taskId: string): Promise<TaskLoad>;
  message(taskId: string, text: string): Promise<boolean>;
  openFile(taskId: string): Promise<boolean>;
  resume(taskId: string, model?: string): Promise<boolean>;
  think(taskId: string, thinking: ThinkingLevel): Promise<boolean>;
}

export async function jsonOf(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

export function createTasksApi(deps: TasksApiDeps): TasksApi {
  const client = clientOf(deps);
  return {
    async load() {
      const res = reached(await client.send("tasks.list", undefined, timeoutOf(deps)));
      if (res === null) return { kind: "unreachable" };
      if (res.status === 404) return { kind: "off" };
      if (!res.ok) return { kind: "unreachable" };
      const read = parseReply("tasks.list", res.status, await jsonOf(res));
      return read.ok ? { kind: "ok", reply: read.data as TasksReply } : { kind: "unreachable" };
    },
    async answer(taskId, answer) {
      const res = reached(await client.send("tasks.answer", { params: { id: taskId }, body: answer }, timeoutOf(deps)));
      if (res === null) return { kind: "failed" };
      if (!res.ok) {
        const { error } = await refusalBody(res);
        if (error === "changed") return { kind: "changed" };
        return { kind: error === "not_waiting" || error === "not_found" ? "gone" : "failed" };
      }
      const read = parseReply("tasks.answer", res.status, await jsonOf(res));
      return read.ok ? { kind: "ok", task: (read.data as { task: TaskRow }).task } : { kind: "gone" };
    },
    async stop(taskId) {
      return reached(await client.send("tasks.stop", { params: { id: taskId }, body: {} }, timeoutOf(deps)))?.ok === true;
    },
    async view(taskId) {
      const res = reached(await client.send("tasks.view", { params: { id: taskId } }, timeoutOf(deps)));
      if (res === null) return { kind: "unreachable" };
      if (res.status === 404) return { kind: "gone" };
      if (!res.ok) return { kind: "unreachable" };
      const read = parseReply("tasks.view", res.status, await jsonOf(res));
      return read.ok ? { kind: "ok", reply: read.data as TaskViewReply } : { kind: "unreachable" };
    },
    async message(taskId, text) {
      return reached(await client.send("tasks.message", { params: { id: taskId }, body: { text } }, timeoutOf(deps)))?.ok === true;
    },
    async openFile(taskId) {
      return reached(await client.send("tasks.open-file", { params: { id: taskId }, body: {} }, timeoutOf(deps)))?.ok === true;
    },
    async resume(taskId, model) {
      return reached(await client.send("tasks.continue", { params: { id: taskId }, body: model === undefined ? {} : { model } }, timeoutOf(deps)))?.ok === true;
    },
    async think(taskId, thinking) {
      return reached(await client.send("tasks.thinking", { params: { id: taskId }, body: { thinking } }, timeoutOf(deps)))?.ok === true;
    },
  };
}
