import { clampWidgetHeight } from "../lifecycle/measure-height.js";
import { background } from "../lifecycle/background.js";
import { createSerial } from "../settings/api.js";
import type { LogicalArea } from "../voice/quick-voice.js";
import type { TasksShell } from "./window.js";

export const TASKS_WIDTH = 384;
const MARGIN = 12;

export function keptInside(at: { x: number; y: number }, height: number, area: LogicalArea): { x: number; y: number } {
  const within = (v: number, from: number, room: number): number => Math.round(Math.max(from, Math.min(v, from + room)));
  return { x: within(at.x, area.left, area.width - TASKS_WIDTH), y: within(at.y, area.top, area.height - height) };
}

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
  let bottomEdge: number | undefined;

  async function toCorner(area: LogicalArea | null): Promise<void> {
    if (area === null) return;
    await win.setPosition(Math.round(area.left + area.width - TASKS_WIDTH - MARGIN), Math.round(area.top + area.height - height - MARGIN));
  }

  async function growFromBottomEdge(next: number): Promise<void> {
    const [at, area] = await Promise.all([win.position(), win.area("window")]);
    bottomEdge ??= at.y + height;
    const bottom = area === null ? bottomEdge : Math.min(bottomEdge, area.top + area.height);
    await win.setSize(TASKS_WIDTH, next);
    await win.setPosition(Math.round(at.x), Math.round(Math.max(area?.top ?? 0, bottom - next)));
  }

  async function resize(): Promise<void> {
    const { content, screen } = win.measure();
    const next = clampWidgetHeight(Math.ceil(content), screen);
    if (next === height) return;
    if (movedByHand) {
      await growFromBottomEdge(next);
      height = next;
      return;
    }
    const area = await win.area("window");
    await win.setSize(TASKS_WIDTH, next);
    height = next;
    if (!movedByHand) await toCorner(area);
  }

  return {
    show: () => serial(async () => {
      movedByHand = false;
      await win.setFocusable(false);
      await resize();
      await toCorner(await win.area("pointer"));
      await win.show();
      await win.setFocusable(true);
    }),
    hide: () => serial(() => win.hide()),
    fit: () => background(serial(resize), "tasks/shell"),
    moved: () => {
      movedByHand = true;
      bottomEdge = undefined;
    },
  };
}
