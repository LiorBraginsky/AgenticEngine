import type { VoiceIndicatorState } from "./voice-controller.js";

export const EV_VOICE_HOTKEY = "voice-hotkey";
export const EV_PANEL_SHOWN = "panel-shown";

export type QuickVoiceMode = "off" | "pill" | "closing";

export type QuickVoiceInput =
  | { type: "hotkey"; voiceActive: boolean }
  | { type: "palette-summoned" }
  | { type: "voice-ended"; error: boolean }
  | { type: "closing-elapsed" };

export type QuickVoiceEffect =
  | "show-pill"
  | "start-voice"
  | "stop-voice"
  | "hide-pill"
  | "hide-pill-later"
  | "expand-palette";

export interface QuickVoiceStep {
  mode: QuickVoiceMode;
  effects: QuickVoiceEffect[];
}

export const ERROR_LINGER_MS = 4_000;

export function quickVoiceStep(mode: QuickVoiceMode, input: QuickVoiceInput): QuickVoiceStep {
  switch (input.type) {
    case "hotkey":
      if (mode === "pill") return { mode: "off", effects: ["stop-voice", "hide-pill"] };
      return { mode: "pill", effects: input.voiceActive ? ["show-pill"] : ["show-pill", "start-voice"] };
    case "palette-summoned":
      return mode === "off" ? { mode, effects: [] } : { mode: "off", effects: ["expand-palette"] };
    case "voice-ended":
      if (mode !== "pill") return { mode, effects: [] };
      return input.error ? { mode: "closing", effects: ["hide-pill-later"] } : { mode: "off", effects: ["hide-pill"] };
    case "closing-elapsed":
      return mode === "closing" ? { mode: "off", effects: ["hide-pill"] } : { mode, effects: [] };
  }
}

export const PILL_WIDTH = 380;
export const PILL_HEIGHT = 106;
export const PILL_MARGIN = 12;

export interface MonitorLike {
  scaleFactor: number;
  workArea: { position: { x: number; y: number }; size: { width: number; height: number } };
}

export interface LogicalArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function logicalWorkArea(m: MonitorLike): LogicalArea {
  const sf = m.scaleFactor > 0 ? m.scaleFactor : 1;
  return {
    left: m.workArea.position.x / sf,
    top: m.workArea.position.y / sf,
    width: m.workArea.size.width / sf,
    height: m.workArea.size.height / sf,
  };
}

export function centeredPosition(m: MonitorLike, width: number, height: number): { x: number; y: number } {
  const a = logicalWorkArea(m);
  return { x: a.left + (a.width - width) / 2, y: a.top + (a.height - height) / 2 };
}

const LABELS: Record<Exclude<VoiceIndicatorState, "error" | "loading">, string> = {
  idle: "",
  listening: "Listening…",
  hearing: "Listening…",
  thinking: "Thinking…",
  working: "Working…",
  speaking: "Speaking…",
  muted: "Muted",
};

export function pillLabel(state: VoiceIndicatorState, detail?: string): string {
  if (state === "error") {
    if (detail === "model_missing") return "Voice models are not on this Mac yet: see Settings → Voice and language";
    if (detail === "voice_disabled") return "Voice is off.";
    return detail !== undefined && detail !== "" ? detail : "Voice error";
  }
  if (state === "loading") {
    return detail !== undefined && detail !== "" && detail !== "connecting" ? "Getting my voice ready…" : "Starting…";
  }
  return LABELS[state];
}
