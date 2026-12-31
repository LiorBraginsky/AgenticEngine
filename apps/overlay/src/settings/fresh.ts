import { background } from "../lifecycle/background.js";
import { loadTurns, type SettingsApiDeps } from "./api.js";
import type { SettingsController } from "./controller.js";

export const FRESH_MS = 3000;
const SLOW_MS = 2000;

export interface FreshDeps {
  api: SettingsApiDeps;
  controller: Pick<SettingsController, "revision" | "connected">;
  load(): Promise<void>;
  readPages(): void;
  isHeld(): boolean;
}

export function keepFresh({ api, controller, load, readPages, isHeld }: FreshDeps): void {
  let isAsking = false;
  let isMissed = false;

  async function look(): Promise<void> {
    const asked = Date.now();
    const reply = await loadTurns(api);
    const isUp = reply.kind === "ok";
    isMissed ||= !isUp || Date.now() - asked >= SLOW_MS || !controller.connected();
    if (isHeld() || document.hidden) return;
    if (!isUp) {
      if (controller.connected()) await load();
      return;
    }
    const before = controller.revision();
    if (!isMissed && (reply.view.revision === undefined || reply.view.revision === before)) return;
    await load();
    if (!isMissed && controller.revision() === before) return;
    isMissed = false;
    readPages();
  }

  const check = (): void => {
    if (isAsking || document.hidden) return;
    isAsking = true;
    background(look().finally(() => { isAsking = false; }), "settings/fresh");
  };
  setInterval(check, FRESH_MS);
  document.addEventListener("visibilitychange", check);
}
