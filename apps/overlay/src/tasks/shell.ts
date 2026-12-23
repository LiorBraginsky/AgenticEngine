import { clampWidgetHeight } from "../lifecycle/measure-height.js";
import { background } from "../lifecycle/background.js";
import { createSerial } from "../settings/api.js";
import type { LogicalArea } from "../voice/quick-voice.js";
import type { TasksShell } from "./window.js";

export const TASKS_WIDTH = 384;
const MARGIN = 12;

export interface TasksWindowHandle {
  show(): Promise<void>;
  hide(): Promise<void>;
  setFocusable(on: boolean): Promise<void>;
  setSize(width: number, height: number): Promise<void>;
  setPosition(x: number, y: number): Promise<void>;
  area(): Promise<LogicalArea | null>;
}

export interface FittedShell extends TasksShell {
  fit(contentHeight: number, screenHeight: number): void;
  moved(): void;
}

export function createTasksShell(win: TasksWindowHandle): FittedShell {
  const serial = createSerial();
  let height = 0;
  let movedByHand = false;

  async function place(): Promise<void> {
    if (movedByHand) return;
    const area = await win.area();
    if (area === null) return;
    await win.setPosition(Math.round(area.left + area.width - TASKS_WIDTH - MARGIN), Math.round(area.top + area.height - height - MARGIN));
  }

  return {
    show: () => serial(async () => {
      movedByHand = false;
      await win.setFocusable(false);
      await place();
      await win.show();
      await win.setFocusable(true);
    }),
    hide: () => serial(() => win.hide()),
    fit(contentHeight, screenHeight) {
      const next = clampWidgetHeight(Math.ceil(contentHeight), screenHeight);
      if (next === height) return;
      height = next;
      background(serial(async () => {
        await win.setSize(TASKS_WIDTH, next);
        await place();
      }), "tasks/shell");
    },
    moved: () => { movedByHand = true; },
  };
}
