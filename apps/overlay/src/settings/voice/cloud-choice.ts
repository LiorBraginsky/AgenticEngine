import { isKeptLocal, type CloudVoice, type VoiceServiceView } from "@agentic/contracts";
import type { VoiceLanguage } from "../types.js";
import { tableLanguages, type VoiceSettings } from "./choices.js";
import type { Screen } from "./live.js";

export const voiceGoesTo = (service: string): string => `Your voice goes to ${service}.`;
export const textGoesTo = (service: string): string => `The text of answers goes to ${service}.`;

export const cloudOf = (voice: VoiceSettings): CloudVoice => voice.cloud ?? { services: [] };

export const voicePageId = (id: string): string => `speech:${id}`;
export const serviceIdOf = (pageId: string): string => pageId.replace(/^speech:/, "");
export const abilitiesOf = ({ hears, speaks }: VoiceServiceView): string => (hears && speaks ? "Listens and speaks" : hears ? "Listens" : "Speaks");
export const isListed = (voice: VoiceSettings, id: string): boolean => cloudOf(voice).services.includes(id);
const hasOwnKey = ({ id, keyProvider }: VoiceServiceView): boolean => keyProvider === undefined || keyProvider === voicePageId(id);

export function isConnected(voice: VoiceSettings, service: VoiceServiceView): boolean {
  if (service.custom === true) return isListed(voice, service.id);
  return service.key === "present" && (!hasOwnKey(service) || isListed(voice, service.id));
}

export const canHear = (voice: VoiceSettings, service: VoiceServiceView): boolean =>
  service.hears && (service.custom !== true || cloudOf(voice).custom?.hearModel !== undefined);

export function canSpeak(voice: VoiceSettings, service: VoiceServiceView): boolean {
  if (service.custom !== true) return service.speaks;
  const custom = cloudOf(voice).custom;
  return service.speaks && custom?.speakModel !== undefined && custom.voice !== undefined;
}

export function voiceToStart(voice: VoiceSettings, { custom, starter }: VoiceServiceView): { id: string; name: string } | undefined {
  const own = custom === true ? cloudOf(voice).custom?.voice : undefined;
  return own === undefined ? starter : { id: own, name: own };
}

export const isUnlisted = (service: VoiceServiceView, lang: VoiceLanguage): boolean => service.starter?.languages.includes(lang) === false;
export const unlistedNote = (service: string): string => `${service} doesn't list this language`;
export const ownRowLanguages = (voice: VoiceSettings, service: VoiceServiceView): VoiceLanguage[] =>
  tableLanguages(voice).filter((l) => isUnlisted(service, l) || isKeptLocal(voice, l));

export const connectedServices = (s: Screen): VoiceServiceView[] => s.services.list().filter((x) => isConnected(s.voice, x));

export const serviceLabel = (s: Screen, id: string): string => s.services.list().find((x) => x.id === id)?.label ?? id;

export const isNotListed = (s: Screen, id: string, lang: VoiceLanguage): boolean => s.services.list().some((x) => x.id === id && isUnlisted(x, lang));

export function connect(voice: VoiceSettings, id: string): void {
  const cloud = cloudOf(voice);
  if (!cloud.services.includes(id)) voice.cloud = { ...cloud, services: [...cloud.services, id] };
}

export function disconnect(voice: VoiceSettings, id: string): void {
  const { hear, speak, services, ...rest } = cloudOf(voice);
  voice.cloud = {
    ...rest,
    services: services.filter((x) => x !== id),
    ...(hear !== undefined && hear.service !== id ? { hear } : {}),
    ...(speak !== undefined && speak.service !== id ? { speak } : {}),
  };
}

export function hearWith(voice: VoiceSettings, service: string | null): void {
  if (service !== null) connect(voice, service);
  const cloud = { ...cloudOf(voice) };
  if (service === null) delete cloud.hear;
  else cloud.hear = { service };
  voice.cloud = cloud;
}

export function speakWith(voice: VoiceSettings, pick: NonNullable<CloudVoice["speak"]> | null): void {
  if (pick !== null) connect(voice, pick.service);
  const cloud = { ...cloudOf(voice) };
  if (pick === null) delete cloud.speak;
  else cloud.speak = pick;
  voice.cloud = cloud;
}
