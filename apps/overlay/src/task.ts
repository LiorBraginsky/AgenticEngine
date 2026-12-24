import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { getAppearance } from "./appearance/prefs.js";
import { openLink } from "./connectors/connectors-api.js";
import { DAEMON_HTTP_BASE } from "./daemon-auth.js";
import { background } from "./lifecycle/background.js";
import { makeWindowDraggable } from "./lifecycle/drag-window.js";
import { clampWidgetHeight } from "./lifecycle/measure-height.js";
import { createSerial, loadSettings } from "./settings/api.js";
import { createTasksApi } from "./tasks/api.js";
import { EV_OPEN_TASK, EV_TASKS_CHANGED, taskOfWindow } from "./tasks/events.js";
import { foldedGroups } from "./tasks/list.js";
import { otherAis } from "./tasks/other-ais.js";
import { createTaskWindow } from "./tasks/task-window.js";
import { keptInside, TASKS_WIDTH } from "./tasks/shell.js";
import { tokenWhenReady } from "./tasks/token.js";
import { applyTheme } from "./ui/ds.js";
import { logicalWorkArea } from "./voice/quick-voice.js";

const host = document.getElementById("task-host");
if (host === null) throw new Error("task.html has no #task-host");
const win = getCurrentWindow();
const theme = (): void => applyTheme(getAppearance(localStorage).theme);
theme();
window.addEventListener("storage", theme);

const screenHeight = window.screen.availHeight || 800;
host.style.setProperty("--tk-screen", `${screenHeight}px`);
async function position(): Promise<{ x: number; y: number }> {
  const [at, scale] = await Promise.all([win.outerPosition(), win.scaleFactor()]);
  return { x: at.x / scale, y: at.y / scale };
}
const serial = createSerial();
let height = 0;
const fit = (): Promise<void> => serial(async () => {
  const next = clampWidgetHeight(Math.ceil(host.getBoundingClientRect().height), screenHeight);
  if (next === height) return;
  height = next;
  await win.setSize(new LogicalSize(TASKS_WIDTH, next));
  const [at, monitor] = await Promise.all([position(), currentMonitor()]);
  if (monitor === null) return;
  const { x, y } = keptInside(at, next, logicalWorkArea(monitor));
  if (x !== Math.round(at.x) || y !== Math.round(at.y)) await win.setPosition(new LogicalPosition(x, y));
});
new ResizeObserver(() => background(fit(), "task")).observe(host);

makeWindowDraggable(host, {
  position,
  moveTo: (x, y) => { win.setPosition(new LogicalPosition(x, y)).catch(() => {}); },
});

async function main(root: HTMLElement, taskId: string): Promise<void> {
  const api = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: await tokenWhenReady() };
  const view = createTaskWindow({
    root,
    taskId,
    api: createTasksApi(api),
    folded: foldedGroups(localStorage),
    otherAis: async () => {
      const loaded = await loadSettings(api);
      return loaded.kind === "ok" ? otherAis(loaded.view) : undefined;
    },
    openLink: (url) => background(openLink(api, url), "task"),
    copy: (text) => background(navigator.clipboard.writeText(text), "task"),
    onAnswered: () => background(emit(EV_TASKS_CHANGED), "task"),
    openInPalette: () => background(emitTo("main", EV_OPEN_TASK, { taskId }), "task"),
    close: () => background(win.close(), "task"),
  });
  await listen(EV_TASKS_CHANGED, () => background(view.refresh(), "task"));
  await view.ready;
  await fit();
  await win.show();
  await win.setFocus();
  view.focus();
}

const taskId = taskOfWindow(win.label);
if (taskId === undefined) background(win.close(), "task");
else background(main(host, taskId), "task");
