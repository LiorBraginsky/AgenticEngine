import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import type { Palette, PaletteDeps } from "../palette/palette.js";
import type { OutboxItem } from "../proactive/api.js";
import { settingsView } from "../settings/api.js";
import { taskAis } from "./ais.js";
import { createTasksApi } from "./api.js";
import { EV_OPEN_TASK, EV_SHOW_TASKS, EV_TASKS_CHANGED, openedTask, TASKS_LABEL } from "./events.js";
import { markerKey, taskMarkers } from "./feed-markers.js";
import { foldedGroups } from "./list.js";
import { otherAis } from "./other-ais.js";
import { createTasksPanel } from "./panel.js";
import { offerTaskMenu, taskMenu } from "./task-menu.js";

const LIVE_ROW_MS = 3_000;

export interface MainSide {
  palette(): Pick<Palette, "view" | "openTasks" | "hidden" | "tasksChanged">;
  visible(): boolean;
  show(): Promise<boolean>;
  leave(): Promise<void>;
}

export interface TasksSide extends NonNullable<PaletteDeps["tasks"]> {
  readonly markers: FeedMarkers;
  open(taskId?: string): Promise<boolean>;
  read(markers: readonly string[]): void;
  arrived(item: OutboxItem): void;
  seen(item: OutboxItem): boolean;
}

export function tasksInPalette(api: Parameters<typeof createTasksApi>[0], { palette, visible, show, leave }: MainSide): TasksSide {
  const tasksApi = createTasksApi(api);
  const panel = createTasksPanel({
    api: tasksApi,
    folded: foldedGroups(localStorage),
    ais: taskAis(() => settingsView(api)),
    otherAis: async () => {
      const view = await settingsView(api);
      return view === undefined ? undefined : otherAis(view);
    },
    openLink: (url) => background(openLink(api, url), "tasks/main-side"),
    openSettings: () => background(leave().then(() => invoke("open_window", { label: "settings" })), "tasks/main-side"),
    copy: (text) => background(navigator.clipboard.writeText(text), "tasks/main-side"),
    onAnswered: () => background(emit(EV_TASKS_CHANGED), "tasks/main-side"),
  });
  const openWindow = (task: string): void => background(leave().then(() => invoke("open_task_window", { task })), "tasks/main-side");
  offerTaskMenu(panel.element, taskMenu({ palette: (id) => palette().openTasks(id), window: openWindow }));
  const lastRead = new Map<string, { at: number; asked: boolean }>();
  async function open(taskId?: string): Promise<boolean> {
    palette().openTasks(taskId);
    const shown = await show();
    if (!shown) palette().hidden();
    return shown;
  }
  const rows = taskMarkers(tasksApi, (id) => palette().openTasks(id));
  let loading = 0;
  const markers: FeedMarkers = {
    list: () => rows.list(),
    async refresh() {
      loading++;
      try {
        return await rows.refresh();
      } finally {
        loading--;
      }
    },
  };
  setInterval(() => {
    if (loading === 0 && visible() && palette().view() === "chat" && markers.list().some((m) => m.task?.status === "working")) palette().tasksChanged();
  }, LIVE_ROW_MS);
  background(listen<unknown>(EV_OPEN_TASK, ({ payload }) => {
    const opened = openedTask(payload);
    if (opened !== undefined) background(open(opened.taskId), "tasks/main-side");
  }), "tasks/main-side");
  background(listen(EV_TASKS_CHANGED, () => {
    if (visible()) palette().tasksChanged();
    if (palette().view() === "tasks") background(panel.refresh(), "tasks/main-side");
  }), "tasks/main-side");
  return {
    panel,
    openWindow,
    showSmallWindow: () => background(leave().then(() => emitTo(TASKS_LABEL, EV_SHOW_TASKS)), "tasks/main-side"),
    markers,
    open,
    read(keys) {
      if (!visible()) return;
      for (const { key, task } of rows.list()) if (keys.includes(key)) lastRead.set(key, { at: Date.now(), asked: task?.status === "waiting" });
    },
    arrived(item) {
      if (item.action?.kind === "open_task" && visible()) palette().tasksChanged(item.action.asks !== true);
    },
    seen(item) {
      if (item.action?.kind !== "open_task") return false;
      const asks = item.action.asks === true;
      if (asks && item.state === "card") return true;
      const read = lastRead.get(markerKey(item.action.taskId));
      return read !== undefined && read.asked === asks && read.at >= Date.parse(item.createdAt);
    },
  };
}
