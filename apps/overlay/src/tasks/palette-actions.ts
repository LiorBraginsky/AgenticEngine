import type { PaletteDeps } from "../palette/palette.js";

export interface TasksAction {
  readonly id: "own-window" | "back" | "window";
  readonly title: string;
  readonly shortcut?: string;
  run(): void;
}

export function tasksActions({ panel, showSmallWindow, openWindow }: NonNullable<PaletteDeps["tasks"]>, back: () => void): TasksAction[] {
  const chosen = panel.chosen();
  const actions: TasksAction[] = [];
  if (chosen !== undefined && openWindow !== undefined) actions.push({ id: "own-window", title: "Open in a small window", run: () => openWindow(chosen) });
  actions.push({ id: "back", title: panel.inThread() ? "Back to Tasks" : "Back to commands", shortcut: "esc", run: back });
  if (!panel.inThread()) actions.push({ id: "window", title: "Open the small Tasks window", run: showSmallWindow });
  return actions;
}
