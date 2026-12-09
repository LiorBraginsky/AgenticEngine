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
