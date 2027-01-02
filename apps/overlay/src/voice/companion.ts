import type { PillPref } from "../appearance/prefs.js";
import type { Captions } from "./captions.js";
import { pillLabel, type MonitorLike } from "./quick-voice.js";
import { placeRect, type Rect } from "./pill-place.js";
import { coversOrb, orbAbovePalette, type OrbSpot, type PaletteRect } from "../palette/corner-orb.js";
import type { PresenceState } from "../presence/state.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

export type CompanionMode = "off" | "shown" | "tucked" | "closing" | "parked";

export type CompanionInput =
  | { type: "hotkey"; voiceActive: boolean }
  | { type: "palette-summoned" }
  | { type: "palette-hidden" }
  | { type: "voice-ended"; error: boolean }
  | { type: "closing-elapsed" }
  | { type: "orb-click" }
  | { type: "orb-double-click" }
  | { type: "dragged" }
  | { type: "tuck" }
  | { type: "hide" };

export type CompanionEffect =
  | "show"
  | "start-voice"
  | "stop-voice"
  | "tuck"
  | "tuck-later"
  | "untuck"
  | "toggle-mic"
  | "hush"
  | "hide"
  | "expand-palette";

export interface CompanionStep {
  mode: CompanionMode;
  effects: CompanionEffect[];
}

const stay = (mode: CompanionMode): CompanionStep => ({ mode, effects: [] });
const comeOut = (voiceActive: boolean): CompanionStep => ({
  mode: "shown",
  effects: voiceActive ? ["show"] : ["show", "start-voice"],
});

export function companionStep(mode: CompanionMode, input: CompanionInput): CompanionStep {
  switch (input.type) {
    case "hotkey":
      if (mode === "shown") return { mode: "tucked", effects: ["stop-voice", "tuck"] };
      return comeOut(input.voiceActive);
    case "palette-summoned":
      return mode === "off" || mode === "parked" ? stay(mode) : { mode: "parked", effects: ["expand-palette"] };
    case "palette-hidden":
      return mode === "parked" ? { mode: "tucked", effects: ["tuck"] } : stay(mode);
    case "voice-ended":
      if (mode !== "shown") return stay(mode);
      return input.error ? { mode: "closing", effects: ["tuck-later"] } : { mode: "tucked", effects: ["tuck"] };
    case "closing-elapsed":
      return mode === "closing" ? { mode: "tucked", effects: ["tuck"] } : stay(mode);
    case "orb-click":
      if (mode === "tucked") return comeOut(false);
      return mode === "shown" ? { mode, effects: ["toggle-mic"] } : stay(mode);
    case "orb-double-click":
      if (mode === "tucked") return comeOut(false);
      return mode === "shown" ? { mode, effects: ["hush"] } : stay(mode);
    case "tuck":
      if (mode === "shown") return { mode: "tucked", effects: ["stop-voice", "tuck"] };
      return mode === "closing" ? { mode: "tucked", effects: ["tuck"] } : stay(mode);
    case "hide":
      return companionOnScreen(mode) ? { mode: "off", effects: ["stop-voice", "hide"] } : stay(mode);
    case "dragged":
      return mode === "tucked" ? { mode: "shown", effects: ["untuck", "start-voice"] } : stay(mode);
  }
}

export function companionOnScreen(mode: CompanionMode): boolean {
  return mode === "shown" || mode === "tucked" || mode === "closing";
}

export const COMPANION_ORB = 140;
export const COMPANION_WIDTH = 240;
export const COMPANION_BARE_HEIGHT = 224;
export const COMPANION_BUBBLE_HEIGHT = 76;
export const COMPANION_BUBBLE_TOP = 196;
export const COMPANION_FULL_HEIGHT = COMPANION_BUBBLE_TOP + COMPANION_BUBBLE_HEIGHT + 8;

export function companionSize(bubble: boolean): { width: number; height: number } {
  return { width: COMPANION_WIDTH, height: bubble ? COMPANION_FULL_HEIGHT : COMPANION_BARE_HEIGHT };
}

export function companionRect(m: MonitorLike, pill: PillPref, bubble: boolean): Rect {
  const r = placeRect(m, pill, companionSize(false));
  return { ...r, height: companionSize(bubble).height };
}

export function roomForBubble(m: MonitorLike, at: { x: number; y: number }): { x: number; y: number } {
  const sf = m.scaleFactor > 0 ? m.scaleFactor : 1;
  const bottom = (m.workArea.position.y + m.workArea.size.height) / sf;
  return { x: at.x, y: Math.min(at.y, Math.floor(bottom - COMPANION_FULL_HEIGHT)) };
}

const ORB_CENTRE_Y = 112;
const ORB_CLEARANCE = 12;

export function parkedSpot(at: { x: number; y: number }, tucked: boolean, palette: PaletteRect & { height: number }): OrbSpot {
  const centre = { x: at.x + COMPANION_WIDTH / 2, y: at.y + ORB_CENTRE_Y };
  return coversOrb(palette, centre, COMPANION_ORB / 2 + ORB_CLEARANCE) ? orbAbovePalette(palette) : { centre, place: tucked ? "edge" : "screen" };
}

export type TuckSide = "left" | "right";

export function tuckedRect(m: MonitorLike, x: number, y: number): Rect & { side: TuckSide } {
  const sf = m.scaleFactor > 0 ? m.scaleFactor : 1;
  const left = m.workArea.position.x / sf;
  const top = m.workArea.position.y / sf;
  const width = m.workArea.size.width / sf;
  const height = m.workArea.size.height / sf;
  const cx = x + COMPANION_WIDTH / 2;
  const side: TuckSide = cx < left + width / 2 ? "left" : "right";
  const clampY = Math.min(top + Math.max(0, height - COMPANION_BARE_HEIGHT), Math.max(top, y));
  const atX = side === "left" ? left - COMPANION_WIDTH / 2 : left + width - COMPANION_WIDTH / 2;
  return { x: Math.round(atX), y: Math.round(clampY), width: COMPANION_WIDTH, height: COMPANION_BARE_HEIGHT, side };
}

export function placesOn(m: MonitorLike, pill: PillPref): { out: { x: number; y: number }; tucked: { x: number; y: number }; side: TuckSide } {
  const out = companionRect(m, pill, false);
  const tucked = tuckedRect(m, out.x, out.y);
  return { out: { x: out.x, y: out.y }, tucked: { x: tucked.x, y: tucked.y }, side: tucked.side };
}

export const GLIDE_MS = 420;

export function glidePoint(from: { x: number; y: number }, to: { x: number; y: number }, t: number): { x: number; y: number } {
  const u = Math.min(1, Math.max(0, t));
  const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  return { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e) };
}

export function orbStateFor(state: VoiceIndicatorState, active: boolean): PresenceState | null {
  if (!active) return null;
  switch (state) {
    case "listening":
    case "hearing":
      return "listening";
    case "thinking":
    case "loading":
      return "thinking";
    case "working":
      return "working";
    case "speaking":
      return "speaking";
    case "error":
      return "attention";
    case "muted":
      return "idle";
    case "idle":
      return null;
  }
}

export function orbStateNow(voice: PresenceState | null, ambient: PresenceState, companionOut: boolean): PresenceState {
  const typedTurn = !companionOut && (ambient === "thinking" || ambient === "working") && (voice === "listening" || voice === "idle");
  return typedTurn ? ambient : (voice ?? ambient);
}

export function bubbleText(
  state: VoiceIndicatorState,
  detail: string | undefined,
  captions: Captions,
  words = true,
): string {
  if (state === "loading" || state === "muted" || state === "error") return pillLabel(state, detail);
  const last = captions.lines.at(-1);
  if (last === undefined || !words) return "";
  if (state === "idle") return "";
  if (state === "listening") return last.kind === "user" && last.live ? last.text : "";
  if (state === "hearing") return last.kind === "user" ? last.text : "";
  if (state === "thinking" || state === "working") return last.kind === "engine" ? "" : last.text;
  return last.text;
}

export const DOUBLE_CLICK_MS = 250;

export type CompanionMenuId = "hush" | "mic" | "tuck" | "hide" | "palette" | "bubble" | "settings";

export type CompanionMenuEntry =
  | { kind: "separator" }
  | { kind: "item"; id: CompanionMenuId; label: string; enabled: boolean; checked?: boolean };

export interface CompanionMenuState {
  mode: CompanionMode;
  voiceActive: boolean;
  muted: boolean;
  speaking: boolean;
  bubbleWords: boolean;
}

export function companionMenu(s: CompanionMenuState): CompanionMenuEntry[] {
  const talking = s.mode === "shown" && s.voiceActive;
  return [
    { kind: "item", id: "hush", label: "Stop talking", enabled: talking && s.speaking },
    { kind: "item", id: "mic", label: s.muted ? "Unmute microphone" : "Mute microphone", enabled: talking },
    { kind: "separator" },
    { kind: "item", id: "tuck", label: "Hide to the edge", enabled: s.mode === "shown" || s.mode === "closing" },
    { kind: "item", id: "hide", label: "Hide completely", enabled: companionOnScreen(s.mode) },
    { kind: "separator" },
    { kind: "item", id: "palette", label: "Open palette", enabled: true },
    { kind: "item", id: "bubble", label: "Show text in bubble", enabled: true, checked: s.bubbleWords },
    { kind: "item", id: "settings", label: "Settings…", enabled: true },
  ];
}
