import type { TasksPanel } from "./panel.js";

export interface TasksAction {
  id: "back" | "window";
  title: string;
  shortcut?: string;
  run(): void;
}

export function tasksActions(tasks: { readonly panel: TasksPanel; showSmallWindow(): void }, back: () => void): TasksAction[] {
  if (tasks.panel.inThread()) return [{ id: "back", title: "Back to Tasks", shortcut: "esc", run: back }];
  return [
    { id: "back", title: "Back to commands", shortcut: "esc", run: back },
    { id: "window", title: "Open the small Tasks window", run: () => tasks.showSmallWindow() },
  ];
}
