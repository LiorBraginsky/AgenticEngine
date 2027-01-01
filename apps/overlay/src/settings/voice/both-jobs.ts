import { isKeptLocal, voiceMode, type VoiceServiceView } from "@agentic/contracts";
import { KEY_PAYS } from "../one-key.js";
import type { EngineSettings } from "../types.js";
import type { Told, ToldMore } from "../ui-types.js";
import { isSpokenByService, listed, tableLanguages, type VoiceSettings } from "./choices.js";
import { canHear, canSpeak, cloudOf } from "./cloud-choice.js";
import { languageName } from "./models-text.js";
import { hasKey, hearingService, speakingService, useService } from "./pick.js";

export type Job = "listens" | "speaks";

export interface Saved {
  before: EngineSettings;
  after: EngineSettings;
  page: Job;
  services: readonly VoiceServiceView[];
  earDownload: string | undefined;
  badgeOf(service: VoiceServiceView): string;
}

interface StartVoice {
  voice: string;
  name: string;
}

const OTHER: Readonly<Record<Job, Job>> = { listens: "speaks", speaks: "listens" };

function firstVoice(voice: VoiceSettings, { custom, starter }: VoiceServiceView): StartVoice | undefined {
  const own = custom === true ? cloudOf(voice).custom?.voice : undefined;
  if (own !== undefined) return { voice: own, name: own };
  return starter === undefined ? undefined : { voice: starter.id, name: starter.name };
}

const serviceOf = (voice: VoiceSettings, job: Job): string | undefined => (job === "listens" ? hearingService(voice) : speakingService(voice)?.service);
const choiceOf = (voice: VoiceSettings, job: Job): string => (voiceMode(voice) === "cloud" ? JSON.stringify(cloudOf(voice)[job === "listens" ? "hear" : "speak"] ?? null) : "null");

function doesIt(voice: VoiceSettings, job: Job, id: string): boolean {
  return serviceOf(voice, job) === id && (job === "listens" || tableLanguages(voice).some((l) => isSpokenByService(voice, l)));
}

const sentence = (parts: readonly string[]): string => parts.filter((p) => p !== "").map((p) => p.replace(/\.$/, "")).join(". ");

function unlisted(voice: VoiceSettings, { starter }: VoiceServiceView): string {
  if (starter === undefined) return "Languages not listed";
  const lacking = tableLanguages(voice).filter((l) => !starter.languages.includes(l) && !isKeptLocal(voice, l));
  return lacking.length === 0 ? "" : `${listed(lacking.map(languageName))} not listed`;
}

const paid = (x: VoiceServiceView): string => (x.custom === true ? "" : KEY_PAYS);

const insteadOf = (doer: string | undefined): string => (doer === undefined ? "" : `It replaces ${doer}`);

function speaksNow(voice: VoiceSettings, services: readonly VoiceServiceView[]): string | undefined {
  const now = speakingService(voice);
  const by = services.find((s) => s.id === now?.service)?.label;
  return by === undefined ? now?.name : `${now?.name ?? ""} from ${by}`;
}

function voiceToo(voice: VoiceSettings, x: VoiceServiceView, badge: string, now: string | undefined): ToldMore | undefined {
  const first = firstVoice(voice, x);
  const here = tableLanguages(voice).filter((l) => isKeptLocal(voice, l));
  if (first === undefined || !canSpeak(voice, x) || here.length === tableLanguages(voice).length) return undefined;
  const stays = here.length === 0 ? "" : `${listed(here.map(languageName))} ${here.length === 1 ? "stays" : "stay"} on this Mac`;
  return { label: "Use its voice too", text: sentence(["Its voice sends Engine's answers", insteadOf(now), unlisted(voice, x), stays, badge, paid(x)]), press: (next) => useService(next.voice, x.id, first) };
}

function earsToo(voice: VoiceSettings, x: VoiceServiceView, badge: string, { now, download }: { now: string | undefined; download: string | undefined }): ToldMore | undefined {
  if (!canHear(voice, x)) return undefined;
  const note = x.starter === undefined && x.custom !== true ? (x.note ?? "") : "";
  return { label: "Let it listen too", text: sentence(["Listening sends your voice", insteadOf(now), note, download === undefined ? "" : `${download} to download`, badge, paid(x)]), press: (next) => useService(next.voice, x.id) };
}

export function toldAfter({ before, after, page, services, earDownload, badgeOf }: Saved): Told | undefined {
  const { voice } = after;
  const job = [page, OTHER[page]].find((j) => choiceOf(before.voice, j) !== choiceOf(voice, j) && serviceOf(voice, j) !== undefined);
  const x = job === undefined ? undefined : services.find((s) => s.id === serviceOf(voice, job));
  if (job === undefined || x === undefined) return undefined;
  const jobs = (["listens", "speaks"] as const).filter((j) => doesIt(voice, j, x.id));
  if (jobs.length === 0) return undefined;
  const text = `${x.label} ${listed(jobs)} ${voice.enabled ? "now" : "when Voice is on"}.`;
  const other = OTHER[job];
  const more = serviceOf(voice, other) === x.id || !hasKey(voice, x) ? undefined : other === "speaks" ? voiceToo(voice, x, badgeOf(x), speaksNow(voice, services)) : earsToo(voice, x, badgeOf(x), { now: services.find((s) => s.id === hearingService(voice))?.label, download: earDownload });
  return { text, ...(more === undefined ? {} : { more }) };
}
