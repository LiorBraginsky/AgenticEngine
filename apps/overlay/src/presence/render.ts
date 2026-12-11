/**
 * Presence renderer (ADR-0023): the orb, or nothing (voice-only).
 *
 * Mount once, then update(): only data attributes and the label change, so CSS
 * animations keep running smoothly between ticks. Built with createElement /
 * createElementNS and textContent only (no innerHTML).
 * DOM-only, no Tauri.
 */
import type { PresenceView } from "./state.js";
import type { PresencePref } from "./prefs.js";

function buildOrb(): HTMLElement {
  const orb = document.createElement("div");
  orb.className = "presence-orb";
  const core = document.createElement("div");
  core.className = "presence-orb-core";
  orb.appendChild(core);
  return orb;
}

export interface PresenceHandle {
  readonly el: HTMLElement;
  update(view: PresenceView): void;
  setPref(pref: PresencePref): void;
  /** Live audio level 0..1 (smoothed by the caller); 0 hands motion back to the CSS loops. */
  setLevel(level: number): void;
}

/**
 * Mounts a presence element at the end of `host` and returns a handle.
 * `size` picks the CSS size variant: "sm" (status strip, 28px) or "lg" (onboarding, 72px).
 */
export function mountPresence(host: HTMLElement, pref: PresencePref, size: "sm" | "lg" = "sm"): PresenceHandle {
  const el = document.createElement("div");
  el.className = `presence presence-${size}`;
  const visual = document.createElement("div");
  visual.className = "presence-visual";
  visual.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "presence-label";
  label.setAttribute("aria-live", "polite");
  el.appendChild(visual);
  el.appendChild(label);
  host.appendChild(el);

  const setPref = (p: PresencePref): void => {
    el.dataset.mode = p.mode;
    if (p.mode === "orb") visual.replaceChildren(buildOrb());
    else visual.replaceChildren(); // voice-only: nothing on screen (ADR-0023 §1)
  };

  const update = (view: PresenceView): void => {
    el.dataset.state = view.state;
    label.textContent = view.label;
    el.classList.toggle("has-label", view.label !== "");
  };

  const setLevel = (level: number): void => {
    const v = Math.min(1, Math.max(0, level));
    el.style.setProperty("--p-level", v.toFixed(3));
    el.classList.toggle("has-level", v > 0);
  };

  setPref(pref);
  update({ state: "idle", label: "", elapsedMs: 0 });
  return { el, update, setPref, setLevel };
}
