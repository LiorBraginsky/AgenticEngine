import type { PresenceEvent } from "../presence/state.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

export { EV_PRESENCE } from "../presence/events.js";

export type PresenceType = Extract<PresenceEvent["type"], "listen-start" | "listen-stop" | "speak-start" | "speak-end">;

export function presenceFor(prev: VoiceIndicatorState, next: VoiceIndicatorState): PresenceType[] {
  const on = (s: VoiceIndicatorState): boolean => s === "listening" || s === "hearing" || s === "thinking" || s === "working" || s === "speaking";
  const out: PresenceType[] = [];
  if (prev === "speaking" && next !== "speaking") out.push("speak-end");
  if (!on(prev) && on(next)) out.push("listen-start");
  if (on(prev) && !on(next)) out.push("listen-stop");
  if (prev === "speaking" && on(next) && next !== "speaking") out.push("listen-start");
  if (next === "speaking" && prev !== "speaking") out.push("speak-start");
  return out;
}

