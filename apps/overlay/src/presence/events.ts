/**
 * Intra-app (Tauri event) channel for presence. NOT part of the Engine wire protocol.
 *
 * Any window can drive the presence shown in the widget window:
 *   emitTo("widget", EV_PRESENCE, { type: "listen-start" })   // voice: mic opened
 *   emitTo("widget", EV_PRESENCE, { type: "speak-start" })    // voice: TTS playing
 *   emitTo("widget", EV_PRESENCE_PREF, { mode: "orb", character: "ember" })
 *
 * Payloads are parsed with an allowlist before use.
 */
import type { PresenceEvent } from "./state.js";

export const EV_PRESENCE = "presence-event";
export const EV_PRESENCE_PREF = "presence-pref";

const EVENT_TYPES: readonly PresenceEvent["type"][] = [
  "listen-start",
  "listen-stop",
  "request-sent",
  "content-shown",
  "speak-start",
  "speak-end",
  "attention",
  "settled",
];

export function parsePresenceEvent(raw: unknown): PresenceEvent | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const t = (raw as { type?: unknown }).type;
  if (typeof t !== "string") return undefined;
  const hit = EVENT_TYPES.find((e) => e === t);
  return hit === undefined ? undefined : { type: hit };
}

/**
 * Live audio level for presence (any window → widget), 0..1: mic level while listening,
 * playback level while speaking. Send it at most ~30 times a second:
 *   emitTo("widget", EV_PRESENCE_LEVEL, { level: 0.42 })
 */
export const EV_PRESENCE_LEVEL = "presence-level";

/** Parse a level payload; anything malformed is undefined, numbers are clamped to 0..1. */
export function parsePresenceLevel(raw: unknown): number | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const level = (raw as { level?: unknown }).level;
  if (typeof level !== "number" || !Number.isFinite(level)) return undefined;
  return Math.min(1, Math.max(0, level));
}
