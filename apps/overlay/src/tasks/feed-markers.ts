import type { TaskRow } from "@agentic/contracts";
import type { FeedMarker, FeedMarkers } from "../conversation/feed-markers.js";
import type { TasksApi } from "./api.js";
import { cardWords, lineOf, lineText } from "./words.js";

function newsOf(task: TaskRow): string | undefined {
  const name = `“${lineText(task.title)}”`;
  switch (task.status) {
    case "done": return task.resultLine ?? `${name} is ready.`;
    case "failed": return `${name}: ${lineOf(task)}.`;
    case "waiting": return `${name} needs your answer${task.card === null ? "." : `: ${cardWords(task.card.ask, task.card.answers, "auto").title}`}`;
    default: return undefined;
  }
}

export function taskMarkers(api: Pick<TasksApi, "load">, open: (taskId: string) => void): FeedMarkers {
  let list: readonly FeedMarker[] = [];
  let seen = "";
  return {
    list: () => list,
    async refresh() {
      const loaded = await api.load();
      if (loaded.kind === "unreachable") return false;
      const next = (loaded.kind === "ok" ? loaded.reply.tasks : []).flatMap((task): FeedMarker[] => {
        const text = newsOf(task);
        if (text === undefined) return [];
        return [{ key: `task-${task.id}`, at: task.endedAt ?? task.updatedAt, text, open: { label: `Open “${lineText(task.title)}”`, run: () => open(task.id) } }];
      });
      const sig = JSON.stringify(next);
      if (sig === seen) return false;
      seen = sig;
      list = next;
      return true;
    },
  };
}
