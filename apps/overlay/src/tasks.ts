import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getAppearance } from "./appearance/prefs.js";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import { activeMonitor } from "./lifecycle/active-monitor.js";
import { background } from "./lifecycle/background.js";
import { makeWindowDraggable } from "./lifecycle/drag-window.js";
import { createTasksApi } from "./tasks/api.js";
import { foldedGroups } from "./tasks/list.js";
import { createTasksShell } from "./tasks/shell.js";
import { createTasksWindow } from "./tasks/window.js";
import { applyTheme } from "./ui/ds.js";
import { logicalWorkArea } from "./voice/quick-voice.js";

const host = document.getElementById("tasks-host");
if (host === null) throw new Error("tasks.html has no #tasks-host");
const win = getCurrentWindow();
const theme = (): void => applyTheme(getAppearance(localStorage).theme);
theme();
window.addEventListener("storage", theme);

const shell = createTasksShell({
  show: () => win.show(),
  hide: () => win.hide(),
  setFocusable: (on) => win.setFocusable(on),
  setSize: (width, height) => win.setSize(new LogicalSize(width, height)),
  setPosition: (x, y) => win.setPosition(new LogicalPosition(x, y)),
  area: async () => {
    const monitor = await activeMonitor();
    return monitor === null ? null : logicalWorkArea(monitor);
  },
});
host.style.setProperty("--tk-screen", `${window.screen.availHeight || 800}px`);
new ResizeObserver(() => shell.fit(host.getBoundingClientRect().height, window.screen.availHeight || 800)).observe(host);

makeWindowDraggable(host, {
  async position() {
    const [at, scale] = await Promise.all([win.outerPosition(), win.scaleFactor()]);
    return { x: at.x / scale, y: at.y / scale };
  },
  moveTo(x, y) {
    shell.moved();
    win.setPosition(new LogicalPosition(x, y)).catch(() => {});
  },
});

async function main(root: HTMLElement): Promise<void> {
  const token = await readAuthToken();
  const tasks = createTasksWindow({
    root,
    api: createTasksApi({ fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token }),
    shell,
    folded: foldedGroups(localStorage),
  });
  window.addEventListener("keydown", (e) => {
    if (!e.isComposing && tasks.key(e.key)) e.preventDefault();
  });
  tasks.start();
}

background(main(host), "tasks");
