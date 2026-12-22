import type { VoiceIndicatorState } from "./voice-controller.js";

export type MicState = "off" | "live" | "muted";

export const EV_VOICE_MIC = "voice-mic";
export const MIC_STATES: readonly MicState[] = ["off", "live", "muted"];

export function micStateFor(state: VoiceIndicatorState, muted: boolean): MicState {
  if (muted || state === "muted") return "muted";
  return state === "listening" || state === "hearing" || state === "thinking" || state === "speaking" ? "live" : "off";
}

export function parseMicState(raw: unknown): MicState | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const s = (raw as { state?: unknown }).state;
  return typeof s === "string" && (MIC_STATES as readonly string[]).includes(s) ? (s as MicState) : undefined;
}
