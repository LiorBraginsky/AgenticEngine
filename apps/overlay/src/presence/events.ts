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

export const EV_PRESENCE_LEVEL = "presence-level";

export function parsePresenceLevel(raw: unknown): number | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const level = (raw as { level?: unknown }).level;
  if (typeof level !== "number" || !Number.isFinite(level)) return undefined;
  return Math.min(1, Math.max(0, level));
}
