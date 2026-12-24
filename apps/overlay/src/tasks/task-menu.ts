import { Menu } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { background } from "../lifecycle/background.js";

export interface TaskMenuActions {
  palette(taskId: string): void;
  window(taskId: string): void;
}

export type PopupTaskMenu = (taskId: string, at: { x: number; y: number }) => void;

export function taskMenu(actions: TaskMenuActions): PopupTaskMenu {
  let open: Menu | undefined;
  return (taskId, at) => {
    background((async () => {
      await open?.close().catch(() => {});
      open = await Menu.new({
        items: [
          { id: "palette", text: "Open in palette", action: () => actions.palette(taskId) },
          { id: "window", text: "Open in a small window", action: () => actions.window(taskId) },
        ],
      });
      await open.popup(new LogicalPosition(at.x, at.y));
    })(), "tasks/task-menu");
  };
}

export function offerTaskMenu(rows: HTMLElement, popup: PopupTaskMenu): void {
  const rowOf = (target: EventTarget | null): HTMLElement | null => (target as Element | null)?.closest<HTMLElement>("[data-task]") ?? null;
  rows.addEventListener("contextmenu", (e) => {
    const row = rowOf(e.target);
    if (row?.dataset["task"] === undefined) return;
    e.preventDefault();
    popup(row.dataset["task"], { x: e.clientX, y: e.clientY });
  });
  rows.addEventListener("keydown", (e) => {
    const asked = e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey) || (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey));
    const row = asked ? rowOf(e.target) : null;
    if (row?.dataset["task"] === undefined) return;
    e.preventDefault();
    const { left, bottom } = row.getBoundingClientRect();
    popup(row.dataset["task"], { x: left, y: bottom });
  });
}
