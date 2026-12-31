import { el } from "../dom/dom.js";

export const NOTIFICATION_MS = 5_000;

export interface NotificationOptions {
  onLeave(): void;
  timers?: { set(run: () => void, ms: number): unknown; clear(timer: unknown): void };
}

export function notification(text: string, { onLeave, timers = { set: (run, ms) => setTimeout(run, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) } }: NotificationOptions): HTMLElement {
  const line = el("div", "ds-notification", [text]);
  let timer = timers.set(onLeave, NOTIFICATION_MS);
  line.addEventListener("mouseenter", () => timers.clear(timer));
  line.addEventListener("mouseleave", () => {
    timers.clear(timer);
    timer = timers.set(onLeave, NOTIFICATION_MS);
  });
  return line;
}
