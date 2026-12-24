import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import type { Palette, PaletteDeps } from "../palette/palette.js";
import type { OutboxItem } from "../proactive/api.js";
import { loadSettings } from "../settings/api.js";
import { createTasksApi } from "./api.js";
import { EV_OPEN_TASK, EV_SHOW_TASKS, EV_TASKS_CHANGED, openedTask, TASKS_LABEL } from "./events.js";
import { taskMarkers } from "./feed-markers.js";
import { foldedGroups } from "./list.js";
import { otherAis } from "./other-ais.js";
import { createTasksPanel } from "./panel.js";
import { offerTaskMenu, taskMenu } from "./task-menu.js";

export interface MainSide {
  palette(): Pick<Palette, "view" | "openTasks" | "hidden" | "tasksChanged">;
  visible(): boolean;
  show(): Promise<boolean>;
}

export interface TasksSide extends NonNullable<PaletteDeps["tasks"]> {
  readonly markers: FeedMarkers;
  open(taskId?: string): Promise<boolean>;
  inConversation(item: OutboxItem): boolean;
}

export function tasksInPalette(api: Parameters<typeof createTasksApi>[0], { palette, visible, show }: MainSide): TasksSide {
  const tasksApi = createTasksApi(api);
  const panel = createTasksPanel({
    api: tasksApi,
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
  async function open(taskId?: string): Promise<boolean> {
    palette().openTasks(taskId);
    const shown = await show();
    if (!shown) palette().hidden();
    return shown;
  }
  background(listen<unknown>(EV_OPEN_TASK, ({ payload }) => {
    const opened = openedTask(payload);
    if (opened !== undefined) background(open(opened.taskId), "tasks/main-side");
  }), "tasks/main-side");
  background(listen(EV_TASKS_CHANGED, () => {
    palette().tasksChanged();
    if (palette().view() === "tasks") background(panel.refresh(), "tasks/main-side");
  }), "tasks/main-side");
  return {
    panel,
    openWindow,
    showSmallWindow: () => background(emitTo(TASKS_LABEL, EV_SHOW_TASKS), "tasks/main-side"),
    markers: taskMarkers(tasksApi, (id) => palette().openTasks(id)),
    open,
    inConversation(item) {
      if (item.action?.kind !== "open_task" || !visible() || palette().view() !== "chat") return false;
      palette().tasksChanged();
      return true;
    },
  };
}
