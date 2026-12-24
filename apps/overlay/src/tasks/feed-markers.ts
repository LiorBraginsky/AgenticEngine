import type { TaskRow } from "@agentic/contracts";
import type { FeedMarker, FeedMarkers } from "../conversation/feed-markers.js";
import type { TasksApi } from "./api.js";
import { cardWords, lineOf, lineText } from "./words.js";

export const markerKey = (taskId: string): string => `task-${taskId}`;

function newsOf(task: TaskRow): string | undefined {
  const name = `“${lineText(task.title)}”`;
  switch (task.status) {
    case "done": return `${name} is ready.${task.resultLine === null ? "" : ` ${task.resultLine}`}`;
    case "failed": return `${name}: ${lineOf(task)}.`;
    case "waiting": return `${name} needs your answer${task.card === null ? "." : `: ${cardWords(task.card.ask, task.card.answers, "auto").title}`}`;
    default: return undefined;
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
      const next = (loaded.kind === "ok" ? loaded.reply.tasks : []).flatMap((task): FeedMarker[] => {
        const text = newsOf(task);
        if (text === undefined) return [];
        return [{ key: markerKey(task.id), at: task.endedAt ?? task.updatedAt, text, startedAt: task.createdAt, open: { label: "Open task", run: () => open(task.id) } }];
      });
      const sig = JSON.stringify(next);
      if (sig === seen) return false;
      seen = sig;
      list = next;
      return true;
    },
  };
}
