import type { TaskRow } from "@agentic/contracts";
import { isNews, type FeedMarker, type FeedMarkers } from "../conversation/feed-markers.js";
import type { TasksApi } from "./api.js";
import { cardWords, lineOf, lineText } from "./words.js";

export const markerKey = (taskId: string): string => `task-${taskId}`;

function lineInFeed(task: TaskRow): string {
  switch (task.status) {
    case "done": return task.resultLine === null ? "Ready" : `Ready: ${lineText(task.resultLine)}`;
    case "waiting": return `Needs your answer${task.card === null ? "" : `: ${cardWords(task.card.ask, task.card.answers, "auto").title}`}`;
    default: return lineOf(task);
  }
}

export function taskMarkers(api: Pick<TasksApi, "load">, open: (taskId: string) => void): FeedMarkers {
  let list: readonly FeedMarker[] = [];
  let seen = "";
  let latest = 0;
  return {
    list: () => list,
    async refresh() {
      const mine = ++latest;
      const loaded = await api.load();
      if (mine !== latest || loaded.kind === "unreachable") return false;
      const next = (loaded.kind === "ok" ? loaded.reply.tasks : []).map((task): FeedMarker => ({
        key: markerKey(task.id),
        at: isNews(task.status) ? task.endedAt ?? task.updatedAt : task.createdAt,
        text: lineText(task.title),
        startedAt: task.createdAt,
        task: { status: task.status, line: lineInFeed(task), open: () => open(task.id) },
      }));
      const sig = JSON.stringify(next);
      if (sig === seen) return false;
      seen = sig;
      list = next;
      return true;
    },
  };
}
