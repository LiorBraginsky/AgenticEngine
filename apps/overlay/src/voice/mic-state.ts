import type { VoiceIndicatorState } from "./voice-controller.js";

export type MicState = "off" | "live" | "muted";

export const EV_VOICE_MIC = "voice-mic";
export const MIC_STATES: readonly MicState[] = ["off", "live", "muted"];

export function micStateFor(state: VoiceIndicatorState, muted: boolean): MicState {
  if (muted || state === "muted") return "muted";
  return state === "listening" || state === "hearing" || state === "thinking" || state === "speaking" ? "live" : "off";
}
