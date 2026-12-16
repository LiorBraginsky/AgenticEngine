/**
 * Speak-first client (spec proactivity-speak-first D6): the daemon's /proactive outbox, card
 * events and the readiness status for Settings. Token only in the Authorization header, never in
 * a URL or a log. Replies cross a trust boundary, so they are parsed with the route's zod schema (ROUTE_IO).
 */
import type { CardEvent, Outbox, ProactiveStatus } from "@agentic/contracts";
import { parseReply } from "@agentic/daemon-client";
import { call, clientOf, reached, timeoutOf, type SettingsApiDeps } from "../settings/api.js";

// The wire schemas live in @agentic/contracts (ROUTE_IO).
export { CHECK_STATES, OutboxItem, ProactiveAction, ProactiveStatus } from "@agentic/contracts";
export type { CardEvent, Outbox } from "@agentic/contracts";

export type ProactiveApiDeps = SettingsApiDeps;

/** A 2xx reply checked with the route's ROUTE_IO schema; null when unreached, not 2xx, unreadable or malformed. */
async function json<T>(res: Response | null, id: "proactive.list" | "proactive.status"): Promise<T | null> {
  if (res === null || !res.ok) return null;
  try {
    const r = parseReply(id, res.status, await res.json());
    return r.ok ? (r.data as T) : null; // r.data is the output of that route's schema (Outbox / ProactiveStatus)
  } catch {
    return null;
  }
}

// fetchOutbox and fetchProactiveStatus still use `call`: today they send no `method` (fetch's
// default GET) and overlay-requests.test.ts pins that; `send` always names the method.

/** New items after the cursor; null when the daemon is unreachable or answers oddly. */
export async function fetchOutbox(deps: ProactiveApiDeps, cursor: { epoch: string | null; after: number }): Promise<Outbox | null> {
  const q = new URLSearchParams({ after: String(cursor.after) });
  if (cursor.epoch !== null) q.set("epoch", cursor.epoch);
  return json<Outbox>(await call(deps, {}, `/proactive?${q.toString()}`), "proactive.list");
}

export type CardEventResult = "ok" | "voice_off" | "busy" | "say_off" | "failed";

/** A card event. "say" answers 409 when voice is off ("voice_off"), Engine is talking ("busy") or speak first is set to Never ("say_off"). */
export async function postCardEvent(deps: ProactiveApiDeps, id: string, event: CardEvent): Promise<CardEventResult> {
  const res = reached(await clientOf(deps).send("proactive.item", { params: { id }, body: { event } }, timeoutOf(deps)));
  if (res === null) return "failed";
  if (res.ok) return "ok";
  if (res.status !== 409) return "failed";
  try {
    const error = ((await res.json()) as { error?: unknown }).error;
    return error === "busy" || error === "say_off" ? error : "voice_off";
  } catch {
    return "voice_off";
  }
}

export async function fetchProactiveStatus(deps: ProactiveApiDeps): Promise<ProactiveStatus | null> {
  return json<ProactiveStatus>(await call(deps, {}, "/proactive/status"), "proactive.status");
}

export async function unmuteToday(deps: ProactiveApiDeps): Promise<boolean> {
  return reached(await clientOf(deps).send("proactive.unmute", { body: {} }, timeoutOf(deps)))?.ok === true;
}

export async function restoreTrigger(deps: ProactiveApiDeps, key: string): Promise<boolean> {
  return reached(await clientOf(deps).send("proactive.restore", { body: { key } }, timeoutOf(deps)))?.ok === true;
}
