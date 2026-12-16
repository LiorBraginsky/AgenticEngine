/**
 * Speak-first client (spec proactivity-speak-first D6): the daemon's /proactive outbox, card
 * events and the readiness status for Settings. Token only in the Authorization header, never in
 * a URL or a log. Replies cross a trust boundary, so they are parsed with zod.
 */
import type { z } from "zod";
import { Outbox, ProactiveStatus, type CardEvent } from "@agentic/contracts";
import { call, type SettingsApiDeps } from "../settings/api.js";

// The wire schemas live in @agentic/contracts (ROUTE_IO).
export { CHECK_STATES, OutboxItem, ProactiveAction, ProactiveStatus } from "@agentic/contracts";
export type { CardEvent, Outbox } from "@agentic/contracts";

export type ProactiveApiDeps = SettingsApiDeps;

function send(deps: ProactiveApiDeps, path: string, init: RequestInit = {}): Promise<Response | null> {
  return call(deps, init.body !== undefined ? { ...init, headers: { "content-type": "application/json" } } : init, `/proactive${path}`);
}

async function json<T>(res: Response | null, schema: z.ZodType<T>): Promise<T | null> {
  if (res === null || !res.ok) return null;
  try {
    const r = schema.safeParse(await res.json());
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** New items after the cursor; null when the daemon is unreachable or answers oddly. */
export async function fetchOutbox(deps: ProactiveApiDeps, cursor: { epoch: string | null; after: number }): Promise<Outbox | null> {
  const q = new URLSearchParams({ after: String(cursor.after) });
  if (cursor.epoch !== null) q.set("epoch", cursor.epoch);
  return json(await send(deps, `?${q.toString()}`), Outbox);
}

export type CardEventResult = "ok" | "voice_off" | "busy" | "say_off" | "failed";

/** A card event. "say" answers 409 when voice is off ("voice_off"), Engine is talking ("busy") or speak first is set to Never ("say_off"). */
export async function postCardEvent(deps: ProactiveApiDeps, id: string, event: CardEvent): Promise<CardEventResult> {
  const res = await send(deps, `/items/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ event }) });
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
  return json(await send(deps, "/status"), ProactiveStatus);
}

export async function unmuteToday(deps: ProactiveApiDeps): Promise<boolean> {
  return (await send(deps, "/unmute", { method: "POST", body: "{}" }))?.ok === true;
}

export async function restoreTrigger(deps: ProactiveApiDeps, key: string): Promise<boolean> {
  return (await send(deps, "/restore", { method: "POST", body: JSON.stringify({ key }) }))?.ok === true;
}
