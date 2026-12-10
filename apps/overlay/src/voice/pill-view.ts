/**
 * The quick-voice pill's DOM (DOM-only, no Tauri): presence, one line of state, an end button.
 * Built with createElement / textContent only. Styles: #voice-pill in panel.css.
 */
import { mountPresence, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import type { VoiceIndicatorState } from "./voice-controller.js";
import { pillLabel } from "./quick-voice.js";

export interface PillView {
  readonly el: HTMLElement;
  readonly presence: PresenceHandle;
  /** Shows the state's label; `detail` (from the daemon) is set as text, never as HTML. */
  setState(state: VoiceIndicatorState, detail?: string): void;
}

export function createPillView(host: HTMLElement, pref: PresencePref, onStop: () => void): PillView {
  const el = document.createElement("div");
  el.id = "voice-pill";
  const presenceHost = document.createElement("div");
  presenceHost.className = "vp-presence";
  const presence = mountPresence(presenceHost, pref);
  const mic = document.createElement("span");
  mic.className = "vp-mic";
  mic.setAttribute("aria-hidden", "true");
  mic.textContent = "🎙";
  const label = document.createElement("span");
  label.className = "vp-label";
  label.setAttribute("role", "status");
  label.setAttribute("aria-live", "polite");
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "vp-stop";
  stop.setAttribute("aria-label", "End voice");
  stop.title = "End voice (⌥⇧Space)";
  stop.textContent = "×";
  stop.addEventListener("click", onStop);
  el.append(presenceHost, mic, label, stop);
  host.appendChild(el);
  return {
    el,
    presence,
    setState(state, detail) {
      label.textContent = pillLabel(state, detail);
      label.title = label.textContent;
      el.dataset["state"] = state;
    },
  };
}
