import type { TaskRow } from "@agentic/contracts";
import { isNews, type FeedMarker, type FeedMarkers } from "../conversation/feed-markers.js";
import type { TasksApi } from "./api.js";
import { taskFiles } from "./task-files.js";
import { cardWords, endedText, lineOf, lineText, lookOf } from "./words.js";

export const markerKey = (taskId: string): string => `task-${taskId}`;

function lineInFeed(task: TaskRow): string {
  switch (task.status) {
    case "done": return endedText(task, "Ready");
    case "waiting": return `Needs your answer${task.card === null ? "" : `: ${cardWords(task.card.ask, task.card.answers, "auto").title}`}`;
    default: return lineOf(task);
  }
}

export function taskMarkers(api: Pick<TasksApi, "load" | "view" | "openFile">, open: (taskId: string) => void): FeedMarkers {
  let list: readonly FeedMarker[] = [];
  let seen = "";
  let latest = 0;
  const filesOf = taskFiles(api);
  return {
    list: () => list,
    async refresh() {
      const mine = ++latest;
      const loaded = await api.load();
      if (mine !== latest || loaded.kind === "unreachable") return false;
      const tasks = loaded.kind === "ok" ? loaded.reply.tasks : [];
      const files = await filesOf(tasks);
      if (mine !== latest) return false;
      const next = tasks.map((task): FeedMarker => ({
        key: markerKey(task.id),
        at: isNews(task.status) ? task.endedAt ?? task.updatedAt : task.createdAt,
        text: lineText(task.title),
        startedAt: task.createdAt,
        task: {
          status: task.status,
          look: lookOf(task),
          line: lineInFeed(task),
          open: () => open(task.id),
          ...(files.has(task.id) ? { file: { ...files.get(task.id)!, open: () => api.openFile(task.id) } } : {}),
        },
      }));
      const sig = JSON.stringify(next);
      if (sig === seen) return false;
      seen = sig;
      list = next;
      return true;
    },
  };
}
