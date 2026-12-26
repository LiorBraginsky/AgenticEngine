import type { CardAction, ProactiveAction } from "./api.js";

export interface CardActionDeps {
  busy(): boolean;
  openPalette(): Promise<boolean>;
  openRituals(): void;
  openLimits(): Promise<boolean>;
  goOn(over: Extract<ProactiveAction, { kind: "go_on_this_month" }>): Promise<boolean>;
  openTask(taskId: string): Promise<boolean>;
  startRitual(runId: string): Promise<boolean>;
  tell(title: string): Promise<boolean>;
}

export function cardAction(d: CardActionDeps): (action: CardAction) => Promise<boolean> {
  return async (action) => {
    if (action.kind === "tell_task") return d.tell(action.title);
    if (action.kind === "open_task") return d.openTask(action.taskId);
    if (action.kind === "open_limits") return d.openLimits();
    if (action.kind === "go_on_this_month") return d.goOn(action);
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
