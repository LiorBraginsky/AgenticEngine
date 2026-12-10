/**
 * The microphone's state, for any UI that wants to show it (the panel, the widget, a future
 * menu-bar glyph). One small seam so the UI thread can style it without reading voice internals:
 *
 *   - `document.documentElement.dataset.voiceMic` in the panel window: "off" | "live" | "muted"
 *     (CSS: `:root[data-voice-mic="live"] …`)
 *   - Tauri event EV_VOICE_MIC to the widget window, payload `{ state }`
 *
 * "live" means the mic is open and its audio goes to the Engine; "muted" means voice is on but
 * the mic is closed (tray / hotkey mute); "off" means no voice session.
 */
import type { VoiceIndicatorState } from "./voice-controller.js";

export type MicState = "off" | "live" | "muted";

export const EV_VOICE_MIC = "voice-mic";
export const MIC_STATES: readonly MicState[] = ["off", "live", "muted"];

/** The mic is live while voice listens, hears, thinks or speaks (barge-in keeps it open). */
export function micStateFor(state: VoiceIndicatorState, muted: boolean): MicState {
  if (muted || state === "muted") return "muted";
  return state === "listening" || state === "hearing" || state === "thinking" || state === "speaking" ? "live" : "off";
}

/** Allowlist parse for a received EV_VOICE_MIC payload. */
export function parseMicState(raw: unknown): MicState | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const s = (raw as { state?: unknown }).state;
  return typeof s === "string" && (MIC_STATES as readonly string[]).includes(s) ? (s as MicState) : undefined;
}
