import { h } from "../dom.js";
import { DEFAULT_PRESENCE } from "../../presence/prefs.js";
import { mountPresence, type PresenceHandle } from "../../presence/render.js";

export interface StageOrb {
  readonly el: HTMLElement;
  wake(): void;
}

export function createStageOrb(): StageOrb {
  const el = h("div", { className: "v-orb", attrs: { "aria-hidden": "true" } });
  let orb: PresenceHandle | null = null;
  return {
    el,
    wake() {
      orb ??= mountPresence(el, DEFAULT_PRESENCE, "lg", "idle");
      orb.wake();
    },
  };
}
