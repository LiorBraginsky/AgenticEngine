import type { VoiceSampleQuery, VoiceSampleReply, VoiceServiceReason, VoiceServiceView, VoiceServiceVoicesReply, VoiceServicesReply } from "@agentic/contracts";
import { parseReply } from "@agentic/daemon-client";
import { clientOf, reached, refusalBody, timeoutOf, type SettingsApiDeps } from "../api.js";

const SLOW_MS = 15_000;

type VoiceRoute = "settings.voice-services" | "settings.voice-services-voices" | "settings.voice-sample";

async function readAs(id: VoiceRoute, res: Response | null): Promise<unknown> {
  if (!res?.ok) return undefined;
  const read = parseReply(id, res.status, await refusalBody(res));
  return read.ok ? read.data : undefined;
}

const failure = (res: Response | null): VoiceServiceReason => (res === null ? "failed" : "unavailable");

export async function loadVoiceServices(deps: SettingsApiDeps): Promise<VoiceServiceView[] | null> {
  const res = reached(await clientOf(deps).send("settings.voice-services", undefined, timeoutOf(deps)));
  return ((await readAs("settings.voice-services", res)) as VoiceServicesReply | undefined)?.services ?? null;
}

export async function loadServiceVoices(deps: SettingsApiDeps, service: string, q: string, cursor?: string): Promise<VoiceServiceVoicesReply> {
  const query = { service, q, ...(cursor === undefined ? {} : { cursor }) };
  const res = reached(await clientOf(deps).send("settings.voice-services-voices", { query }, { timeoutMs: SLOW_MS, ...timeoutOf(deps) }));
  return ((await readAs("settings.voice-services-voices", res)) as VoiceServiceVoicesReply | undefined) ?? { reachable: false, reason: failure(res) };
}

export async function loadVoiceSample(deps: SettingsApiDeps, query: VoiceSampleQuery): Promise<VoiceSampleReply> {
  const res = reached(await clientOf(deps).send("settings.voice-sample", { query: { ...query } }, { timeoutMs: SLOW_MS, ...timeoutOf(deps) }));
  return ((await readAs("settings.voice-sample", res)) as VoiceSampleReply | undefined) ?? { ok: false, reason: failure(res) };
}
