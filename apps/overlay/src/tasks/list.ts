import type { TaskCard, TaskRow } from "@agentic/contracts";
import { el } from "../ui/ds.js";
import { agoText, lineOf, lineText } from "./words.js";

export const GROUPS = ["needs", "working", "done"] as const;
export type GroupId = (typeof GROUPS)[number];

const TITLES: Readonly<Record<GroupId, string>> = { needs: "Needs you", working: "Working", done: "Done" };
const MARKS: Readonly<Record<TaskRow["status"], string>> = { waiting: "◐", failed: "!", working: "◌", done: "✓", stopped: "–" };

export function groupOf(task: TaskRow): GroupId {
  if (task.status === "waiting" || task.status === "failed") return "needs";
  return task.status === "working" ? "working" : "done";
}

export type AskingTask = TaskRow & { card: TaskCard };
export const asks = (task: TaskRow): task is AskingTask => task.status === "waiting" && task.card !== null;

export interface FoldedGroups {
  has(id: GroupId): boolean;
  set(id: GroupId, folded: boolean): void;
}

const FOLDED_KEY = "tasks-folded";

export function foldedGroups(storage: Pick<Storage, "getItem" | "setItem">): FoldedGroups {
  const read = (): GroupId[] => {
    try {
      const raw: unknown = JSON.parse(storage.getItem(FOLDED_KEY) ?? "[]");
      return Array.isArray(raw) ? GROUPS.filter((id) => raw.includes(id)) : [];
    } catch {
      return [];
    }
  };
  const folded = new Set(read());
  return {
    has: (id) => folded.has(id),
    set: (id, on) => {
      if (folded.has(id) === on) return;
      if (on) folded.add(id);
      else folded.delete(id);
      try {
        storage.setItem(FOLDED_KEY, JSON.stringify([...folded]));
      } catch {
      }
    },
  };
}

export interface TaskListOptions {
  tasks: readonly TaskRow[];
  now: number;
  folded: FoldedGroups;
  onCard(task: AskingTask): void;
}

function taskRow(task: TaskRow, { now, onCard }: TaskListOptions): HTMLElement {
  const parts = [
    el("span", "tk-mark", [MARKS[task.status]]),
    el("span", "tk-name", [lineText(task.title)]),
    el("span", "tk-time", [agoText(task.endedAt ?? task.updatedAt, now)]),
    el("span", "tk-line-small", [lineOf(task)]),
  ];
  parts[0]?.setAttribute("aria-hidden", "true");
  let row: HTMLElement;
  if (!asks(task)) row = el("div", "tk-row", parts);
  else {
    const opener = el("button", "tk-row", parts);
    opener.type = "button";
    opener.addEventListener("click", () => onCard(task));
    row = opener;
  }
  row.dataset["task"] = task.id;
  row.dataset["status"] = task.status;
  return row;
}

export function renderTaskList(options: TaskListOptions): HTMLElement {
  const { tasks, folded } = options;
  if (tasks.length === 0) {
    return el("div", "tk-empty", [el("h2", "tk-title", ["No tasks yet"]), el("p", "tk-note", ["Try saying “Compare three note apps.”"])]);
  }
  return el("div", "tk-list", GROUPS.map((id) => {
    const own = tasks.filter((t) => groupOf(t) === id);
    if (own.length === 0) return null;
    const summary = el("summary", "tk-group", [`${TITLES[id]} · ${own.length}`]);
    summary.dataset["group"] = id;
    summary.dataset["noDrag"] = "";
    const group = el("details", undefined, [summary, ...own.map((t) => taskRow(t, options))]);
    group.open = !folded.has(id);
    group.addEventListener("toggle", () => folded.set(id, !group.open));
    return group;
  }));
}
