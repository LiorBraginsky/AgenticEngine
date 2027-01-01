import { background } from "../lifecycle/background.js";
import { loadTurns, type SettingsApiDeps } from "./api.js";
import type { SettingsController } from "./controller.js";
import type { ConnState } from "./ui-types.js";

export const FRESH_MS = 3000;

export interface FreshDeps {
  api: SettingsApiDeps;
  controller: Pick<SettingsController, "revision" | "connected" | "unsaved">;
  follow(): Promise<boolean>;
  readPages(): void;
  isBusy(): boolean;
  takeMissed(): boolean;
  tell(state: ConnState): void;
}

export function keepFresh({ api, controller, follow, readPages, isBusy, takeMissed, tell }: FreshDeps): { readLater(): void } {
  let isAsking = false;
  let isMissed = false;
  let isRetried = false;

  async function followOnce(): Promise<boolean> {
    const isAgain = isRetried && controller.unsaved();
    isRetried = controller.unsaved();
    return !isAgain && follow();
  }

  async function look(): Promise<void> {
    const reply = await loadTurns(api);
    const now = reply.kind === "ok" ? "connected" : reply.kind;
    const failed = takeMissed();
    isMissed ||= failed || reply.kind !== "ok" || !controller.connected();
    if (reply.kind !== "ok") isRetried = false;
    if (document.hidden) return;
    if (isBusy()) return tell(now);
    if (reply.kind !== "ok") {
      const isRead = controller.connected() && !controller.unsaved() && (await follow());
      return tell(isRead ? "connected" : now);
    }
    isMissed ||= reply.view.revision !== undefined && reply.view.revision !== controller.revision();
    if (isMissed && (await followOnce())) {
      isMissed = false;
      readPages();
    }
    if (controller.connected()) tell("connected");
  }

  const check = (): void => {
    if (isAsking || document.hidden) return;
    isAsking = true;
    background(look().finally(() => { isAsking = false; }), "settings/fresh");
  };
  setInterval(check, FRESH_MS);
  document.addEventListener("visibilitychange", check);
  return { readLater: () => { isMissed = true; } };
}
