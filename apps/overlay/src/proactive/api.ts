import { z } from "zod";
import { ProactiveAction, type CardEvent, type Outbox, type ProactiveStatus } from "@agentic/contracts";
import { parseReply } from "@agentic/daemon-client";
import { clientOf, reached, refusalBody, timeoutOf, type SettingsApiDeps } from "../settings/api.js";

export const CardAction = z.union([ProactiveAction, z.object({ kind: z.literal("tell_task"), title: z.string().min(1).max(200) })]);
export type CardAction = z.infer<typeof CardAction>;

export { OutboxItem, ProactiveAction, ProactiveStatus } from "@agentic/contracts";
export type { CardEvent, Outbox } from "@agentic/contracts";

export type ProactiveApiDeps = SettingsApiDeps;

async function json<T>(res: Response | null, id: "proactive.list" | "proactive.status"): Promise<T | null> {
  if (res === null || !res.ok) return null;
  try {
    const r = parseReply(id, res.status, await res.json());
    return r.ok ? (r.data as T) : null;
  } catch {
    return null;
  }
}

export async function fetchOutbox(deps: ProactiveApiDeps, cursor: { epoch: string | null; after: number }): Promise<Outbox | null> {
  const query = { after: String(cursor.after), ...(cursor.epoch !== null ? { epoch: cursor.epoch } : {}) };
  return json<Outbox>(reached(await clientOf(deps).send("proactive.list", { query }, timeoutOf(deps))), "proactive.list");
}

export type CardEventResult = "ok" | "voice_off" | "busy" | "say_off" | "failed";

export async function postCardEvent(deps: ProactiveApiDeps, id: string, event: CardEvent): Promise<CardEventResult> {
  const res = reached(await clientOf(deps).send("proactive.item", { params: { id }, body: { event } }, timeoutOf(deps)));
  if (res === null) return "failed";
  if (res.ok) return "ok";
  if (res.status !== 409) return "failed";
  const { error } = await refusalBody(res);
  return error === "busy" || error === "say_off" ? error : "voice_off";
}

export async function fetchProactiveStatus(deps: ProactiveApiDeps): Promise<ProactiveStatus | null> {
  return json<ProactiveStatus>(reached(await clientOf(deps).send("proactive.status", undefined, timeoutOf(deps))), "proactive.status");
}

export async function unmuteToday(deps: ProactiveApiDeps): Promise<boolean> {
  return reached(await clientOf(deps).send("proactive.unmute", { body: {} }, timeoutOf(deps)))?.ok === true;
}

export async function restoreTrigger(deps: ProactiveApiDeps, key: string): Promise<boolean> {
  return reached(await clientOf(deps).send("proactive.restore", { body: { key } }, timeoutOf(deps)))?.ok === true;
}
