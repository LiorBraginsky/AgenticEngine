import type { ProactiveAction } from "./api.js";

export interface CardActionDeps {
  busy(): boolean;
  openPalette(): Promise<boolean>;
  openRituals(): void;
  openLimits(): Promise<boolean>;
  openTask(taskId: string): Promise<boolean>;
  startRitual(runId: string): Promise<boolean>;
}

export function cardAction(d: CardActionDeps): (action: ProactiveAction) => Promise<boolean> {
  return async (action) => {
    if (action.kind === "open_task") return d.openTask(action.taskId);
    if (action.kind === "open_limits") return d.openLimits();
    if (action.kind === "open_commitments") {
      if (!(await d.openPalette())) return false;
      d.openRituals();
      return true;
    }
    if (d.busy()) return false;
    await d.openPalette();
    return d.startRitual(action.runId);
  };
}
