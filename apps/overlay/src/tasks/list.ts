import type { TaskCard, TaskModel, TaskRow } from "@agentic/contracts";
import { el, freeText, pressRow } from "../ui/index.js";
import { agoText, lineOf, lineText, lookOf } from "./words.js";

export const GROUPS = ["needs", "working", "done"] as const;
export type GroupId = (typeof GROUPS)[number];

const TITLES: Readonly<Record<GroupId, string>> = { needs: "Needs you", working: "Working", done: "Done" };
export const groupTitle = (id: GroupId, count: number): string => `${TITLES[id]} · ${count}`;
const MARKS: Readonly<Record<ReturnType<typeof lookOf>, string>> = { waiting: "◐", failed: "!", working: "◌", done: "✓", stopped: "–", denied: "–" };

export function groupOf(task: TaskRow): GroupId {
  if (task.status === "waiting" || task.status === "failed") return "needs";
  return task.status === "working" ? "working" : "done";
}

export type AskingTask = TaskRow & { card: TaskCard };
export const asks = (task: TaskRow): task is AskingTask => task.status === "waiting" && task.card !== null;

export const isActive = (task: TaskRow): boolean => task.status === "working" || task.status === "waiting";

export type FoldId = GroupId | "steps";

export interface FoldedGroups {
  has(id: FoldId): boolean;
  set(id: FoldId, folded: boolean): void;
}

const FOLDS: readonly FoldId[] = [...GROUPS, "steps"];
const FOLDED_KEY = "tasks-folded";

export function foldedGroups(storage: Pick<Storage, "getItem" | "setItem">): FoldedGroups {
  const read = (): FoldId[] => {
    try {
      const raw: unknown = JSON.parse(storage.getItem(FOLDED_KEY) ?? "[]");
      return Array.isArray(raw) ? FOLDS.filter((id) => raw.includes(id)) : [];
    } catch {
      return [];
    }
  };
  let folded = new Set(read());
  return {
    has: (id) => folded.has(id),
    set: (id, on) => {
      if (folded.has(id) === on) return;
      folded = new Set(read());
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
  markOf(model: TaskModel): Element;
  onOpen(task: TaskRow): void;
}

export function taskRow(task: TaskRow, { now, markOf, onOpen }: Pick<TaskListOptions, "now" | "markOf" | "onOpen">): HTMLElement {
  const mark = task.model === undefined ? el("span", "tk-mark", [MARKS[lookOf(task)]]) : el("span", "tk-ai-mark", [markOf(task.model)]);
  mark.setAttribute("aria-hidden", "true");
  return pressRow({
    title: freeText(el("span", "tk-name", [lineText(task.title)])),
    sub: [...(task.model === undefined ? [] : [lineText(task.model.name)]), lineOf(task)].join(" · "),
    lead: mark,
    aside: agoText(task.endedAt ?? task.updatedAt, now),
    look: "tile",
    className: "tk-row",
    attrs: { "data-task": task.id, "data-status": lookOf(task) },
    onClick: () => onOpen(task),
  });
}

export function renderTaskList(options: TaskListOptions): HTMLElement {
  const { tasks, folded } = options;
  if (tasks.length === 0) {
    return el("div", "tk-empty", [el("h2", "tk-title", ["No tasks yet"]), el("p", "tk-note", ["Try saying “Compare three note apps.”"])]);
  }
  return el("div", "tk-list", GROUPS.map((id) => {
    const own = tasks.filter((t) => groupOf(t) === id);
    if (own.length === 0) return null;
    const summary = el("summary", "tk-group", [groupTitle(id, own.length)]);
    summary.dataset["group"] = id;
    summary.dataset["noDrag"] = "";
    const group = el("details", undefined, [summary, ...own.map((t) => taskRow(t, options))]);
    group.open = !folded.has(id);
    group.addEventListener("toggle", () => folded.set(id, !group.open));
    return group;
  }));
}
