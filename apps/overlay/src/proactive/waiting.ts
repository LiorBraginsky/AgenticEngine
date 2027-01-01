import { listen } from "@tauri-apps/api/event";
import { z } from "zod";
import { background } from "../lifecycle/background.js";
import { badge } from "../ui/index.js";
import { EV_PROACTIVE_WAITING } from "./events.js";

const Waiting = z.object({ token: z.number(), count: z.number().int().nonnegative() });

export function showWaiting(host: HTMLElement, count: number): void {
  host.querySelector(".proactive-waiting")?.remove();
  if (count === 0) return;
  const sign = badge(`${count} more`, { className: "proactive-waiting" });
  sign.title = "Close this card to see the next one";
  host.querySelector(".proactive-state")?.append(sign);
}

export function followWaiting(host: HTMLElement, tokenOnScreen: () => number | undefined): void {
  background(listen<unknown>(EV_PROACTIVE_WAITING, (event) => {
    const told = Waiting.safeParse(event.payload);
    if (told.success && told.data.token === tokenOnScreen()) showWaiting(host, told.data.count);
  }), "proactive/waiting");
}
