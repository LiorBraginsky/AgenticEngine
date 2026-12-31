import type { VoiceSampleReply, VoiceServiceView, VoiceServiceVoicesReply } from "@agentic/contracts";
import type { HttpSurfaceBinding } from "@agentic/kernel";
import type { CloudSpeaking } from "../models/index.js";
import type { ApiKeyName } from "../secrets/index.js";

export interface VoiceServices {
  list(): VoiceServiceView[];
  voices(service: string, q: string, cursor: string | undefined): Promise<VoiceServiceVoicesReply>;
  sample(service: string, voice: string): Promise<VoiceSampleReply>;
  keyName(provider: string): ApiKeyName | undefined;
  hearing(): { label: string } | undefined;
  speaking(): Pick<CloudSpeaking, "label" | "speaks"> | undefined;
}

export interface VoiceServicesDeps {
  voiceServices?: VoiceServices;
  localSample?: (model: string, voice: string | undefined) => Promise<VoiceSampleReply>;
}

const MAX_PARAM = 500;

const refused = (reason: "bad_query" | "unknown_service"): Response => Response.json({ error: reason }, { status: 400 });

type Routes = HttpSurfaceBinding<"settings">["routes"];

export function voiceServicesRoutes({ voiceServices, localSample }: VoiceServicesDeps): Pick<Routes, "settings.voice-services" | "settings.voice-services-voices" | "settings.voice-sample"> {
  const has = (id: string): boolean => voiceServices?.list().some((s) => s.id === id) ?? false;
  return {
    "settings.voice-services": () => Response.json({ services: voiceServices?.list() ?? [] }),
    "settings.voice-services-voices": async (_req, { url }) => {
      const { service, q, cursor } = params(url);
      if (service === undefined || tooLong(url)) return refused("bad_query");
      if (!voiceServices || !has(service)) return refused("unknown_service");
      return Response.json(await voiceServices.voices(service, q ?? "", cursor));
    },
    "settings.voice-sample": async (_req, { url }) => {
      const { service, model, voice } = params(url);
      if (tooLong(url) || (service === undefined) === (model === undefined)) return refused("bad_query");
      if (model !== undefined) {
        const reply: VoiceSampleReply = localSample ? await localSample(model, voice) : { ok: false, reason: "unavailable" };
        return Response.json(reply);
      }
      if (voice === undefined) return refused("bad_query");
      if (!voiceServices || service === undefined || !has(service)) return refused("unknown_service");
      return Response.json(await voiceServices.sample(service, voice));
    },
  };
}

function params(url: URL): Partial<Record<"service" | "model" | "voice" | "q" | "cursor", string>> {
  return Object.fromEntries([...url.searchParams].filter(([, v]) => v !== ""));
}

function tooLong(url: URL): boolean {
  return [...url.searchParams.values()].some((v) => v.length > MAX_PARAM);
}
