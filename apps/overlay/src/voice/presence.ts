import type { VoiceIndicatorState } from "./voice-controller.js";

/**
 * Presence events for the widget (UI/UX thread, PR #149: `presence-event` with a `type`). The
 * widget owns the listening/speaking look; the panel only keeps a small text label.
 */
export const EV_PRESENCE = "presence-event";
export type PresenceType = "listen-start" | "listen-stop" | "speak-start" | "speak-end";

/** Which presence events a voice state change implies (pure, so the order is easy to check). */
export function presenceFor(prev: VoiceIndicatorState, next: VoiceIndicatorState): PresenceType[] {
  const on = (s: VoiceIndicatorState): boolean => s === "listening" || s === "hearing" || s === "thinking" || s === "speaking";
  const out: PresenceType[] = [];
  if (prev === "speaking" && next !== "speaking") out.push("speak-end");
  if (!on(prev) && on(next)) out.push("listen-start");
  if (on(prev) && !on(next)) out.push("listen-stop");
  if (next === "speaking" && prev !== "speaking") out.push("speak-start");
  return out;
}

