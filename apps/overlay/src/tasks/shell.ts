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
  position(): Promise<{ x: number; y: number }>;
  area(under: "pointer" | "window"): Promise<LogicalArea | null>;
  measure(): { content: number; screen: number };
}

export interface FittedShell extends TasksShell {
  fit(): void;
  moved(): void;
}

export function createTasksShell(win: TasksWindowHandle): FittedShell {
  const serial = createSerial();
  let height = 0;
  let movedByHand = false;

  async function toCorner(): Promise<void> {
    const area = await win.area("pointer");
    if (area === null) return;
    await win.setPosition(Math.round(area.left + area.width - TASKS_WIDTH - MARGIN), Math.round(area.top + area.height - height - MARGIN));
  }

  async function keepBottomEdge(before: number): Promise<void> {
    const [at, area] = await Promise.all([win.position(), win.area("window")]);
    await win.setPosition(Math.round(at.x), Math.round(Math.max(area?.top ?? 0, at.y + before - height)));
  }

  async function resize(): Promise<void> {
    const { content, screen } = win.measure();
    const next = clampWidgetHeight(Math.ceil(content), screen);
    if (next === height) return;
    const before = height;
    height = next;
    await win.setSize(TASKS_WIDTH, next);
    await (movedByHand ? keepBottomEdge(before) : toCorner());
  }

  return {
    show: () => serial(async () => {
      movedByHand = false;
      await win.setFocusable(false);
      await resize();
      await toCorner();
      await win.show();
      await win.setFocusable(true);
    }),
    hide: () => serial(() => win.hide()),
    fit: () => background(serial(resize), "tasks/shell"),
    moved: () => { movedByHand = true; },
  };
}
