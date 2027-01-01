import { background } from "../lifecycle/background.js";

export interface ControlNow {
  active(): Promise<boolean>;
  stop(): Promise<boolean>;
}

export interface StopButton {
  label(): "Stop" | "Stopping…" | undefined;
  look(): void;
  press(): void;
  reset(): void;
}

export function createStopButton(control: ControlNow | undefined, changed: () => void): StopButton {
  let state: "no" | "may" | "asked" = "no";
  let request = 0;
  const turn = (to: typeof state): void => {
    if (state === to) return;
    state = to;
    changed();
  };
  const look = async (deps: ControlNow): Promise<void> => {
    const asked = request;
    const on = await deps.active();
    if (asked === request && state !== "asked") turn(on ? "may" : "no");
  };
  const press = async (deps: ControlNow): Promise<void> => {
    const asked = request;
    turn("asked");
    if (!(await deps.stop()) && asked === request) turn("may");
  };
  return {
    label: () => (state === "no" ? undefined : state === "may" ? "Stop" : "Stopping…"),
    look: () => { if (control) background(look(control), "palette/stop-button"); },
    press: () => { if (control && state === "may") background(press(control), "palette/stop-button"); },
    reset: () => { request += 1; state = "no"; },
  };
}
