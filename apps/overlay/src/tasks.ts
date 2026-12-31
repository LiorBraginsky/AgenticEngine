import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { followAppearance } from "./appearance/look.js";
import { DAEMON_HTTP_BASE } from "./daemon-auth.js";
import { activeMonitor } from "./lifecycle/active-monitor.js";
import { background } from "./lifecycle/background.js";
import { makeWindowDraggable } from "./lifecycle/drag-window.js";
import { settingsView } from "./settings/api.js";
import { taskAis } from "./tasks/ais.js";
import { createTasksApi } from "./tasks/api.js";
import { EV_OPEN_TASK, EV_SHOW_TASKS, EV_TASKS_CHANGED } from "./tasks/events.js";
import { foldedGroups } from "./tasks/list.js";
import { createTasksShell } from "./tasks/shell.js";
import { offerTaskMenu, taskMenu } from "./tasks/task-menu.js";
import { tokenWhenReady } from "./tasks/token.js";
import { createTasksWindow } from "./tasks/window.js";
import { logicalWorkArea } from "./voice/quick-voice.js";

const host = document.getElementById("tasks-host");
if (host === null) throw new Error("tasks.html has no #tasks-host");
const win = getCurrentWindow();
followAppearance();

const screenHeight = window.screen.availHeight || 800;
async function position(): Promise<{ x: number; y: number }> {
  const [at, scale] = await Promise.all([win.outerPosition(), win.scaleFactor()]);
  return { x: at.x / scale, y: at.y / scale };
}

const shell = createTasksShell({
  show: () => win.show(),
  hide: () => win.hide(),
  setFocusable: (on) => win.setFocusable(on),
  setSize: (width, height) => win.setSize(new LogicalSize(width, height)),
  setPosition: (x, y) => win.setPosition(new LogicalPosition(x, y)),
  position,
  measure: () => ({ content: host.getBoundingClientRect().height, screen: screenHeight }),
  area: async (under) => {
    const monitor = await (under === "pointer" ? activeMonitor() : currentMonitor());
    return monitor === null ? null : logicalWorkArea(monitor);
  },
});
host.style.setProperty("--tk-screen", `${screenHeight}px`);
new ResizeObserver(() => shell.fit()).observe(host);

makeWindowDraggable(host, {
  position,
  moveTo(x, y) {
    shell.moved();
    win.setPosition(new LogicalPosition(x, y)).catch(() => {});
  },
});

const openInPalette = (taskId: string | undefined): void => background(emitTo("main", EV_OPEN_TASK, { taskId }), "tasks");
offerTaskMenu(host, taskMenu({ palette: openInPalette, window: (task) => background(invoke("open_task_window", { task }), "tasks") }));

async function main(root: HTMLElement): Promise<void> {
  const api = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: await tokenWhenReady() };
  const tasks = createTasksWindow({
    root,
    api: createTasksApi(api),
    shell,
    folded: foldedGroups(localStorage),
    ais: taskAis(() => settingsView(api)),
    onOpen: openInPalette,
    onAnswered: () => background(emit(EV_TASKS_CHANGED), "tasks"),
  });
  await Promise.all([listen(EV_SHOW_TASKS, tasks.showList), listen(EV_TASKS_CHANGED, () => background(tasks.refresh(), "tasks"))]);
  window.addEventListener("keydown", (e) => {
    if (!e.isComposing && tasks.key(e.key)) e.preventDefault();
  });
  tasks.start();
}

background(main(host), "tasks");
