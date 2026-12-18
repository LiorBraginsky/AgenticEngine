/**
 * The companion: the voice surface when the look has an orb. The Talk shortcut puts a large orb on
 * screen and it listens at once; a bubble under it shows the words of whoever is talking. When the
 * conversation ends, the orb tucks half behind the nearest screen edge, dimmed, with the mic off,
 * and still shows what the Engine is doing. A click on it, the shortcut, or dragging it out brings
 * it back and it listens again.
 *
 * It lives in the main window, like the pill (quick-voice.ts says why). While the palette is open
 * the companion is parked; it comes back when the palette leaves.
 *
 * DOM-free and Tauri-free: the step function, the geometry and the bubble's text are pure;
 * quick-voice-mount.ts runs the effects.
 */
import type { PillPref } from "../appearance/prefs.js";
import type { Captions } from "./captions.js";
import { pillLabel, type MonitorLike } from "./quick-voice.js";
import { placeRect, type Rect } from "./pill-place.js";
import type { PresenceState } from "../presence/state.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

/**
 * off: not on screen. shown: on screen, in a conversation. tucked: half behind the edge, mic off.
 * closing: shows an error for a moment, then tucks. parked: the palette is open in this window.
 */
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
  | { type: "tuck" }   // the menu's "Hide to the edge"
  | { type: "hide" };  // the menu's "Hide completely"

export type CompanionEffect =
  | "show"            // window → companion size at its place, shown without taking focus
  | "start-voice"
  | "stop-voice"
  | "tuck"            // window → half behind the nearest edge, dimmed, no bubble
  | "tuck-later"      // keep the error on screen for ERROR_LINGER_MS, then send closing-elapsed
  | "untuck"          // the user dragged it out: it stays where it was dropped, full colour
  | "toggle-mic"      // close the mic, or open it again; the conversation stays on
  | "hush"            // the Engine stops talking mid-phrase; the conversation stays on
  | "hide"            // the window leaves the screen and is the palette's again
  | "expand-palette"; // give the window back its palette size, centred; voice keeps going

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
      // The shortcut on a companion in conversation ends it: the orb tucks away, mic off.
      if (mode === "shown") return { mode: "tucked", effects: ["stop-voice", "tuck"] };
      return comeOut(input.voiceActive);
    case "palette-summoned":
      return mode === "off" || mode === "parked" ? stay(mode) : { mode: "parked", effects: ["expand-palette"] };
    case "palette-hidden":
      // Voice ends when the palette is hidden (main.ts), so the orb comes back resting at the edge.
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

/** The companion (not the palette) is what the main window shows. */
export function companionOnScreen(mode: CompanionMode): boolean {
  return mode === "shown" || mode === "tucked" || mode === "closing";
}

// ── Geometry (logical px) ───────────────────────────────────────────────────

/** The orb's body. Its canvas is 160% of that (presence.css), which the window must fit. */
export const COMPANION_ORB = 140;
export const COMPANION_WIDTH = 240;
/** The window with no bubble: the orb's canvas, 224 px, top to bottom. */
export const COMPANION_BARE_HEIGHT = 224;
/** Room for the bubble: up to three lines of text. It starts inside the orb's lower glow. */
export const COMPANION_BUBBLE_HEIGHT = 76;
export const COMPANION_BUBBLE_TOP = 196;
export const COMPANION_FULL_HEIGHT = COMPANION_BUBBLE_TOP + COMPANION_BUBBLE_HEIGHT + 8;

export function companionSize(bubble: boolean): { width: number; height: number } {
  return { width: COMPANION_WIDTH, height: bubble ? COMPANION_FULL_HEIGHT : COMPANION_BARE_HEIGHT };
}

/** Where the companion stands on this monitor: the place chosen for the voice surface (Appearance). */
export function companionRect(m: MonitorLike, pill: PillPref, bubble: boolean): Rect {
  // Placed by its bare size, so the orb does not move when the bubble comes and goes.
  const r = placeRect(m, pill, companionSize(false));
  return { ...r, height: companionSize(bubble).height };
}

export type TuckSide = "left" | "right" | "top" | "bottom";

/**
 * The tucked place for a companion whose window is at `x, y`: the orb's centre on an edge of the
 * work area, so half of it is past the edge. A side edge, unless the top or bottom edge is much
 * nearer (an orb left in the default corner goes sideways). The other coordinate is kept inside
 * the screen. At the top the hidden half is behind the menu bar, at the bottom behind the Dock.
 */
export function tuckedRect(m: MonitorLike, x: number, y: number): Rect & { side: TuckSide } {
  const sf = m.scaleFactor > 0 ? m.scaleFactor : 1;
  const left = m.workArea.position.x / sf;
  const top = m.workArea.position.y / sf;
  const width = m.workArea.size.width / sf;
  const height = m.workArea.size.height / sf;
  // The orb's centre: the middle of the bare window.
  const cx = x + COMPANION_WIDTH / 2;
  const cy = y + COMPANION_BARE_HEIGHT / 2;
  const sideX: TuckSide = cx < left + width / 2 ? "left" : "right";
  const sideY: TuckSide = cy < top + height / 2 ? "top" : "bottom";
  const dx = sideX === "left" ? cx - left : left + width - cx;
  const dy = sideY === "top" ? cy - top : top + height - cy;
  const side = dy < dx * TUCK_VERTICAL_BIAS ? sideY : sideX;
  const clampX = Math.min(left + Math.max(0, width - COMPANION_WIDTH), Math.max(left, x));
  const clampY = Math.min(top + Math.max(0, height - COMPANION_BARE_HEIGHT), Math.max(top, y));
  const at =
    side === "left" ? { x: left - COMPANION_WIDTH / 2, y: clampY }
    : side === "right" ? { x: left + width - COMPANION_WIDTH / 2, y: clampY }
    : side === "top" ? { x: clampX, y: top - COMPANION_BARE_HEIGHT / 2 }
    : { x: clampX, y: top + height - COMPANION_BARE_HEIGHT / 2 };
  return { x: Math.round(at.x), y: Math.round(at.y), width: COMPANION_WIDTH, height: COMPANION_BARE_HEIGHT, side };
}
/** The top or bottom edge wins only when it is this many times nearer than the side edge. */
export const TUCK_VERTICAL_BIAS = 0.5;

/** How long the orb takes to float to the edge, or back out (ms). */
export const GLIDE_MS = 420;

/** Where a window gliding from `from` to `to` is at `t` (0..1): it starts gently and settles gently. */
export function glidePoint(from: { x: number; y: number }, to: { x: number; y: number }, t: number): { x: number; y: number } {
  const u = Math.min(1, Math.max(0, t));
  const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; // ease in-out cubic
  return { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e) };
}

/**
 * What the orb shows for a voice state, or null when voice has nothing to say about it (no
 * conversation: the orb then shows what the Engine is doing in the background). The orb's states
 * were drawn for exactly these moments: the surface takes the voice in while it listens, winds
 * into a vortex while it thinks, and sends waves out while it speaks.
 */
export function orbStateFor(state: VoiceIndicatorState, active: boolean): PresenceState | null {
  if (!active) return null;
  switch (state) {
    case "listening":
    case "hearing":
      return "listening";
    case "thinking":
    case "loading":
      return "thinking";
    case "speaking":
      return "speaking";
    case "error":
      return "attention";
    case "muted":
      return "idle"; // the mic is closed: it rests, and the bubble says so
    case "idle":
      return null;
  }
}

// ── Bubble ──────────────────────────────────────────────────────────────────

/**
 * The bubble's text, or "" for no bubble. Plain words only: the user's while they talk, what the
 * Engine is doing while it thinks, the Engine's while it speaks. It is gone when the phrase is
 * over. Loading, muted and errors show as a short state line, also when `words` is off.
 */
export function bubbleText(
  state: VoiceIndicatorState,
  detail: string | undefined,
  captions: Captions,
  words = true,
): string {
  if (state === "loading" || state === "muted" || state === "error") return pillLabel(state, detail);
  const last = captions.lines.at(-1);
  // "Show text in bubble" is off: only the state lines above are shown.
  if (last === undefined || !words) return "";
  // Only the open mic with nobody talking has no bubble: a finished phrase is gone then.
  if (state === "idle") return "";
  if (state === "listening") return last.kind === "user" && last.live ? last.text : "";
  // Hearing, thinking, speaking: the newest words. Between "speaking" and its first sentence that
  // is still the user's phrase or what the Engine was doing, so the bubble does not blink.
  return last.text;
}

// ── Gestures and the menu ───────────────────────────────────────────────────

/** A second click this soon after the first makes a double click; a single click waits it out. */
export const DOUBLE_CLICK_MS = 250;

export type CompanionMenuId = "hush" | "mic" | "tuck" | "hide" | "palette" | "bubble" | "settings";

export type CompanionMenuEntry =
  | { kind: "separator" }
  | { kind: "item"; id: CompanionMenuId; label: string; enabled: boolean; checked?: boolean };

export interface CompanionMenuState {
  mode: CompanionMode;
  /** A voice session is on. */
  voiceActive: boolean;
  muted: boolean;
  speaking: boolean;
  /** The bubble shows the words of the conversation. */
  bubbleWords: boolean;
}

/** The orb's context menu, for what it is doing now. Items that do nothing now are greyed. */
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
