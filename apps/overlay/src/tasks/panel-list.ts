import type { TaskModel, TaskRow } from "@agentic/contracts";
import { el } from "../ui/ds.js";
import { GROUPS, groupOf, groupTitle, taskRow, type FoldedGroups, type GroupId } from "./list.js";

export const rowId = (taskId: string): string => `tk-row-${taskId}`;

export function keepEqual(parent: HTMLElement, next: readonly (Node | null)[]): void {
  const wanted = next.filter((n) => n !== null);
  const have = [...parent.childNodes];
  wanted.forEach((node, i) => {
    const old = have[i];
    if (old === node) return;
    if (old === undefined) parent.append(node);
    else if (!old.isEqualNode(node)) old.replaceWith(node);
  });
  for (const extra of [...parent.childNodes].slice(wanted.length)) extra.remove();
}

export interface PanelListDeps {
  folded: FoldedGroups;
  now(): number;
  markOf(model: TaskModel): Element;
  onOpen(task: TaskRow): void;
  onSelect(taskId: string): void;
  onFold(): void;
}

export interface PanelList {
  readonly element: HTMLElement;
  open(tasks: readonly TaskRow[], searching: boolean): TaskRow[];
  paint(tasks: readonly TaskRow[], searching: boolean, selected: string | undefined): void;
}

interface GroupView {
  box: HTMLElement;
  fold: HTMLButtonElement;
  name: HTMLElement;
  rows: HTMLElement;
}

export function createPanelList({ folded, now, markOf, onOpen, onSelect, onFold }: PanelListDeps): PanelList {
  const element = el("div", "tk-panel-list");

  const groups = new Map<GroupId, GroupView>(GROUPS.map((id) => {
    const fold = el("button", "tk-group");
    fold.type = "button";
    fold.dataset["group"] = id;
    const name = el("p", "tk-group-name");
    for (const head of [fold, name]) head.addEventListener("mousedown", (e) => e.preventDefault());
    fold.addEventListener("click", () => {
      folded.set(id, !folded.has(id));
      onFold();
    });
    const rows = el("div");
    rows.setAttribute("role", "listbox");
    return [id, { box: el("div", undefined, [fold, rows]), fold, name, rows }];
  }));

  let mouse = "";

  const isOpen = (id: GroupId, searching: boolean): boolean => searching || !folded.has(id);

  function rowOf(task: TaskRow, selected: boolean): HTMLElement {
    const row = taskRow(task, { now: now(), markOf, onOpen });
    row.tabIndex = -1;
    row.id = rowId(task.id);
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(selected));
    row.addEventListener("mousemove", (e) => {
      const at = `${e.clientX} ${e.clientY}`;
      if (at === mouse) return;
      mouse = at;
      if (row.getAttribute("aria-selected") !== "true") onSelect(task.id);
    });
    return row;
  }

  return {
    element,
    open: (tasks, searching) => GROUPS.flatMap((id) => (isOpen(id, searching) ? tasks.filter((t) => groupOf(t) === id) : [])),
    paint(tasks, searching, selected) {
      keepEqual(element, [...groups].map(([id, { box, fold, name, rows }]) => {
        const own = tasks.filter((t) => groupOf(t) === id);
        if (own.length === 0) return null;
        const title = groupTitle(id, own.length);
        fold.textContent = name.textContent = title;
        fold.setAttribute("aria-expanded", String(isOpen(id, searching)));
        rows.setAttribute("aria-label", title);
        rows.hidden = !isOpen(id, searching);
        for (const row of rows.children) row.setAttribute("aria-selected", String(selected !== undefined && row.id === rowId(selected)));
        keepEqual(rows, rows.hidden ? [] : own.map((t) => rowOf(t, t.id === selected)));
        const head = searching ? name : fold;
        if (box.firstChild !== head) box.firstChild?.replaceWith(head);
        return box;
      }));
    },
  };
}
