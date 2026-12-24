import { emitTo, listen } from "@tauri-apps/api/event";
import { background } from "../lifecycle/background.js";

export const EV_ONBOARDING_OPEN = "onboarding-open";
export const EV_IS_ONBOARDING_OPEN = "is-onboarding-open";

export function watchOnboardingOpen(widget: string): () => boolean {
  let open = false;
  background(listen<unknown>(EV_ONBOARDING_OPEN, (event) => { open = event.payload === true; })
    .then(() => emitTo(widget, EV_IS_ONBOARDING_OPEN)), "onboarding/open-state");
  return () => open;
}
