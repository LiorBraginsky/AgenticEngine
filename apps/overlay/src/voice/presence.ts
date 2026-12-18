import type { PresenceEvent } from "../presence/state.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

export { EV_PRESENCE } from "../presence/events.js";

/**
 * Presence events for the widget. The
 * widget owns the listening/speaking look; the panel only keeps a small text label.
 */
export type PresenceType = Extract<PresenceEvent["type"], "listen-start" | "listen-stop" | "speak-start" | "speak-end">;

/** Which presence events a voice state change implies (pure, so the order is easy to check). */
export function presenceFor(prev: VoiceIndicatorState, next: VoiceIndicatorState): PresenceType[] {
  const on = (s: VoiceIndicatorState): boolean => s === "listening" || s === "hearing" || s === "thinking" || s === "speaking";
  const out: PresenceType[] = [];
  if (prev === "speaking" && next !== "speaking") out.push("speak-end");
  if (!on(prev) && on(next)) out.push("listen-start");
  if (on(prev) && !on(next)) out.push("listen-stop");
  // The reply is over and the mic is still open: the look goes back to listening, not to rest.
  if (prev === "speaking" && on(next) && next !== "speaking") out.push("listen-start");
  if (next === "speaking" && prev !== "speaking") out.push("speak-start");
  return out;
}

