/**
 * Quick voice: a second global hotkey that starts a voice conversation with no palette.
 *
 * The main window becomes a pill in the top-right corner (redesign v1, PRS-NEW variant B): the orb
 * and a sound / thinking animation on top, captions of the conversation under them. The same hotkey ends it. The palette
 * hotkey while the pill is up expands it back into the palette and voice keeps going.
 *
 * Why the main window becomes the pill (instead of a separate window): the voice session, the mic
 * and the brain path all live in this webview, and WKWebView may pause mic capture in a hidden
 * window. A visible pill keeps the webview live, and the pill itself tells the user the mic is on.
 *
 * DOM-free and Tauri-free: the step function and geometry are pure; main.ts runs the effects.
 */
import type { VoiceIndicatorState } from "./voice-controller.js";

/** Tauri event from the voice hotkey (lib.rs); no payload. */
export const EV_VOICE_HOTKEY = "voice-hotkey";
/** Tauri event: the palette hotkey showed the main window (lib.rs); no payload. */
export const EV_PANEL_SHOWN = "panel-shown";

/** off: no pill. pill: the pill is up. closing: the pill shows an error, then hides. */
export type QuickVoiceMode = "off" | "pill" | "closing";

export type QuickVoiceInput =
  | { type: "hotkey"; voiceActive: boolean }
  | { type: "palette-summoned" }
  | { type: "voice-ended"; error: boolean }
  | { type: "closing-elapsed" };

export type QuickVoiceEffect =
  | "show-pill"        // window → pill size, top-right, shown without taking focus
  | "start-voice"
  | "stop-voice"
  | "hide-pill"        // hide the window, then give it back its palette size
  | "hide-pill-later"  // keep the error on screen for ERROR_LINGER_MS, then send closing-elapsed
  | "expand-palette";  // give the window back its palette size, centred; voice keeps going

export interface QuickVoiceStep {
  mode: QuickVoiceMode;
  effects: QuickVoiceEffect[];
}

/** How long a failed quick-voice session keeps its error on the pill. */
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

// ── Geometry (logical px) ───────────────────────────────────────────────────

/** Variant B (PRS-NEW): always this size: orb row (32) + two caption lines (2 × 20) + padding. */
export const PILL_WIDTH = 380;
export const PILL_HEIGHT = 106;
/** Gap from the right and top edges of the work area (the menu bar is outside it). */
export const PILL_MARGIN = 12;

/** The parts of a Tauri Monitor this needs (physical px + scale factor). */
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

export function pillPosition(m: MonitorLike): { x: number; y: number } {
  const a = logicalWorkArea(m);
  return { x: a.left + a.width - PILL_WIDTH - PILL_MARGIN, y: a.top + PILL_MARGIN };
}

export function centeredPosition(m: MonitorLike, width: number, height: number): { x: number; y: number } {
  const a = logicalWorkArea(m);
  return { x: a.left + (a.width - width) / 2, y: a.top + (a.height - height) / 2 };
}

/** Where the widget card goes while the pill is up, so the two do not overlap. */
export function widgetTopBelowPill(m: MonitorLike): number {
  return logicalWorkArea(m).top + PILL_MARGIN + PILL_HEIGHT + 8;
}

// ── Label ───────────────────────────────────────────────────────────────────

const LABELS: Record<Exclude<VoiceIndicatorState, "error" | "loading">, string> = {
  idle: "",
  listening: "Listening…",
  hearing: "Listening…",
  thinking: "Thinking…",
  speaking: "Speaking…",
  muted: "Muted",
};

/** The pill's one line of text. `detail` comes from the daemon: callers set it with textContent. */
export function pillLabel(state: VoiceIndicatorState, detail?: string): string {
  if (state === "error") {
    if (detail === "voice_disabled") return "Voice is off: turn it on in Settings";
    return detail !== undefined && detail !== "" ? detail : "Voice error";
  }
  if (state === "loading") {
    return detail !== undefined && detail !== "" && detail !== "connecting" ? `Loading ${detail}…` : "Starting…";
  }
  return LABELS[state];
}
