import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import type { Palette, PaletteDeps } from "../palette/palette.js";
import { loadSettings } from "../settings/api.js";
import { createTasksApi } from "./api.js";
import { EV_OPEN_TASK, EV_SHOW_TASKS, EV_TASKS_CHANGED, openedTask, TASKS_LABEL } from "./events.js";
import { foldedGroups } from "./list.js";
import { otherAis } from "./other-ais.js";
import { createTasksPanel } from "./panel.js";
import { offerTaskMenu, taskMenu } from "./task-menu.js";

export interface MainSide {
  palette(): Pick<Palette, "view" | "openTasks" | "hidden">;
  show(): Promise<boolean>;
}

export function tasksInPalette(api: Parameters<typeof createTasksApi>[0], { palette, show }: MainSide): NonNullable<PaletteDeps["tasks"]> {
  const panel = createTasksPanel({
    api: createTasksApi(api),
    folded: foldedGroups(localStorage),
    otherAis: async () => {
      const loaded = await loadSettings(api);
      return loaded.kind === "ok" ? otherAis(loaded.view) : undefined;
    },
    openLink: (url) => background(openLink(api, url), "tasks/main-side"),
    openSettings: () => background(invoke("open_window", { label: "settings" }), "tasks/main-side"),
    copy: (text) => background(navigator.clipboard.writeText(text), "tasks/main-side"),
    onAnswered: () => background(emit(EV_TASKS_CHANGED), "tasks/main-side"),
  });
  const openWindow = (task: string): void => background(invoke("open_task_window", { task }), "tasks/main-side");
  offerTaskMenu(panel.element, taskMenu({ palette: (id) => palette().openTasks(id), window: openWindow }));
  background(listen<unknown>(EV_OPEN_TASK, ({ payload }) => {
    const opened = openedTask(payload);
    if (opened === undefined) return;
    palette().openTasks(opened.taskId);
    background(show().then((shown) => { if (!shown) palette().hidden(); }), "tasks/main-side");
  }), "tasks/main-side");
  background(listen(EV_TASKS_CHANGED, () => {
    if (palette().view() === "tasks") background(panel.refresh(), "tasks/main-side");
  }), "tasks/main-side");
  return { panel, openWindow, showSmallWindow: () => background(emitTo(TASKS_LABEL, EV_SHOW_TASKS), "tasks/main-side") };
}
