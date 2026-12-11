/**
 * Speak-first client (spec proactivity-speak-first D6): the daemon's /proactive outbox, card
 * events and the readiness status for Settings. Token only in the Authorization header, never in
 * a URL or a log. Replies cross a trust boundary, so they are parsed with zod.
 */
import { z } from "zod";
import { call, type SettingsApiDeps } from "../settings/api.js";

export type ProactiveApiDeps = SettingsApiDeps;

export const ProactiveAction = z.union([
  z.object({ kind: z.literal("start_ritual"), runId: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("open_commitments") }),
]);
export type ProactiveAction = z.infer<typeof ProactiveAction>;

export const OutboxItem = z.object({
  id: z.string().uuid(),
  seq: z.number().int().nonnegative(),
  createdAt: z.string(),
  text: z.string().max(400),
  trigger: z.object({ kind: z.enum(["ritual", "reminder", "handoff"]), label: z.string().max(200) }),
  action: ProactiveAction.optional(),
  state: z.enum(["card", "waiting_cue", "speaking_soon", "spoken"]),
  canSay: z.boolean(),
  why: z.string().max(600),
});
export type OutboxItem = z.infer<typeof OutboxItem>;
const Outbox = z.object({ epoch: z.string().max(100), items: z.array(OutboxItem).max(50) });
export type Outbox = z.infer<typeof Outbox>;

export const CHECK_STATES = ["clear", "blocked", "unknown"] as const;
export const ProactiveStatus = z.object({
  level: z.enum(["never", "once", "armed"]),
  mutedUntil: z.string().nullable(),
  silenced: z.array(z.object({ key: z.string(), label: z.string(), why: z.enum(["never", "ignored"]) })).max(100),
  checks: z.array(z.object({ id: z.string(), state: z.enum(CHECK_STATES), label: z.string() })).max(40),
});
export type ProactiveStatus = z.infer<typeof ProactiveStatus>;

export type CardEvent = "shown" | "withdrawn" | "opened" | "dismissed" | "why" | "mute_today" | "never" | "say";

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
