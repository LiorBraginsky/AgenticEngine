import { addedLanguages, isKeptLocal, voiceMode, type MyModel, type ServiceTerms, type VoiceServiceView } from "@agentic/contracts";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { BRAIN_VAR, modelName, myModels, pickOwn, providerOf, talkingRef } from "./my-models.js";
import type { EngineSettings, SettingsView, VoiceLanguage, VoiceModelsView } from "./types.js";
import { listed, modelHere, neededModels, tableLanguages, type VoiceSettings } from "./voice/choices.js";
import { canHear, canSpeak, cloudOf, voiceToStart } from "./voice/cloud-choice.js";
import { loadOf } from "./voice/load.js";

export const PARTS = ["thinks", "listens", "speaks", "remembers"] as const;
export type Part = (typeof PARTS)[number];
export type VoicePart = "listens" | "speaks";

export const MEMORY_VAR = "AGENTIC_MODEL_MEMORY";

export interface Known {
  view: SettingsView;
  services: readonly VoiceServiceView[];
  models: VoiceModelsView | null;
}

export interface Offer {
  service: VoiceServiceView;
  model?: MyModel;
  uses: ReadonlySet<Part>;
  can: ReadonlySet<Part>;
}

export const DOES: Readonly<Record<VoicePart, (voice: VoiceSettings, s: VoiceServiceView) => boolean>> = {
  listens: canHear,
  speaks: (voice, s) => canSpeak(voice, s) && voiceToStart(voice, s) !== undefined,
};
export const speechGoesTo = (service: string): string => `What Engine says aloud goes to ${service}.`;
const CLOUD_PART = { listens: "hear", speaks: "speak" } as const;

export function serviceNow(voice: VoiceSettings, services: readonly VoiceServiceView[], part: VoicePart): VoiceServiceView | undefined {
  const cloud = cloudOf(voice);
  const id = cloud[CLOUD_PART[part]]?.service;
  if (voiceMode(voice) !== "cloud" || id === undefined || !cloud.services.includes(id)) return undefined;
  return services.find((s) => s.id === id && (part === "listens" ? s.hears : s.speaks));
}

export const isForced = (view: SettingsView, name: string): boolean => view.status.overriddenByEnv.includes(name);
export const thinkingNow = (view: SettingsView): string | null => (isForced(view, BRAIN_VAR) ? view.status.running.brain.ref : talkingRef(view));
export const rememberingNow = (view: SettingsView): string | null =>
  isForced(view, MEMORY_VAR) ? view.status.running.memory.ref : (view.settings.models.memory ?? thinkingNow(view));

export function offerFor({ view, services }: Known, provider: string): Offer | undefined {
  const { voice } = view.settings;
  const chat = view.catalog.providers.find((p) => p.keyProvider === provider && p.connection === "api-key" && p.endpoint === undefined && p.comingSoon !== true);
  const service = services.find((s) => s.keyProvider === provider && s.custom !== true);
  const isPresent = view.status.keys.some((k) => k.provider === provider && k.state === "present");
  if (!isPresent || chat === undefined || service === undefined) return undefined;
  const does = (["listens", "speaks"] as const).filter((p) => DOES[p](voice, service));
  const isOurs = (ref: string | null): boolean => ref !== null && providerOf(view, ref)?.keyProvider === provider;
  const first = chat.suggestedModels[0];
  const model = pickOwn(view, isOurs) ?? (first === undefined ? undefined : { ref: `${chat.vendor}:${first}`, name: chat.modelNames?.[first] ?? first });
  if (model === undefined || does.length === 0) return undefined;
  const uses = new Set<Part>([
    ...(isOurs(thinkingNow(view)) ? ["thinks" as const] : []),
    ...(["listens", "speaks"] as const).filter((p) => serviceNow(voice, services, p)?.id === service.id),
    ...(isOurs(rememberingNow(view)) ? ["remembers" as const] : []),
  ]);
  const rests = model.paused === true;
  const free: Part[] = [...(rests || isForced(view, BRAIN_VAR) ? [] : ["thinks" as const]), ...does, ...(rests || isForced(view, MEMORY_VAR) ? [] : ["remembers" as const])];
  return { service, model, uses, can: new Set(free.filter((p) => !uses.has(p))) };
}

export const followsThinking = ({ settings }: SettingsView, { uses }: Offer): boolean => settings.models.memory === null && uses.has("thinks");

const TOP = ["agent", "models", "myModels"] as const;
const VOICE = ["mode", "cloud", "stt", "listen", "tts"] as const;

export interface Touched {
  field: (typeof TOP)[number] | (typeof VOICE)[number];
  had: unknown;
  got: unknown;
}

export const isVoiceField = (field: Touched["field"]): field is (typeof VOICE)[number] => VOICE.some((v) => v === field);
const read = (s: EngineSettings, field: Touched["field"]): unknown => (isVoiceField(field) ? s.voice[field] : s[field]);
const inOrder = (_key: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a, inOrder) === JSON.stringify(b, inOrder);

export const touchedBy = (before: EngineSettings, after: EngineSettings): Touched[] =>
  [...TOP, ...VOICE].map((field) => ({ field, had: read(before, field), got: read(after, field) })).filter(({ had, got }) => !same(had, got));

export const isAsApplied = (s: EngineSettings, touched: readonly Touched[]): boolean => touched.length > 0 && touched.every(({ field, got }) => same(read(s, field), got));

export function putBack(next: EngineSettings, touched: readonly Touched[]): void {
  for (const { field, had } of touched) Object.assign(isVoiceField(field) ? next.voice : next, { [field]: structuredClone(had) });
}

export const labelOf = (view: SettingsView, id: string): string => (view.catalog.voiceModels.find((m) => m.id === id)?.label ?? id).replace(/ \([^)]*\)$/, "");
const namesOf = (view: SettingsView, ids: readonly string[]): string => listed([...new Set(ids.map((id) => labelOf(view, id)))]);

function localNow(view: SettingsView, part: VoicePart): string[] {
  const { voice } = view.settings;
  return neededModels(voice, voiceMode(voice) === "easy" ? "easy" : "manual")[CLOUD_PART[part]];
}

export function doerOf({ view, services }: Known, part: Part): string | undefined {
  if (part === "listens" || part === "speaks") return serviceNow(view.settings.voice, services, part)?.label ?? `${namesOf(view, localNow(view, part))} on this Mac`;
  const ref = part === "thinks" ? thinkingNow(view) : rememberingNow(view);
  return ref === null ? undefined : (myModels(view).find((m) => m.ref === ref)?.name ?? modelName(view, ref));
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const helpersOf = ({ models }: Known): string[] => models?.helpers.map((x) => x.id) ?? [];

export interface Fact {
  title: string;
  text: string;
}

export const KEY_PAYS = "Any cost goes to your key";

export interface Consent {
  sent: string;
  facts: Fact[];
  terms: (ServiceTerms & { label: string })[];
}

const SENT: Readonly<Record<Part, string>> = { thinks: "your messages", listens: "your voice", speaks: "what Engine says aloud", remembers: "the talks and facts Engine remembers" };

export const whenItThinks = (view: SettingsView, isMemoryApart: boolean): Fact[] => [
  { title: "When it thinks", text: `With your messages go your rules, what Engine remembers about you and your past days, and what it reads to answer${isMemoryApart ? ", even with Remembers off" : ""}.` },
  { title: "Tasks and rituals", text: "Rituals use the model that thinks, and tasks can too, so what they read goes there." },
  ...(view.settings.voice.enabled ? [{ title: "People or a TV nearby", text: "While Engine listens, words it hears from other people or a TV can go there as text too." }] : []),
];

export function consentFor(k: Known, { service }: Offer, parts: readonly Part[]): Consent {
  return {
    sent: `${capital(listed(parts.map((p) => SENT[p])))} will go to ${service.label}. ${KEY_PAYS}.`,
    facts: [...whenItThinks(k.view, !parts.includes("remembers")), { title: "Before you press", text: "Nothing changes until you press the button." }],
    terms: service.terms === undefined ? [] : [{ ...service.terms, label: service.label }],
  };
}

export interface Missing {
  key: string;
  text: string;
  what: string;
  ids: string[];
  helpers: string[];
}

export function missingNow(k: Known, { uses }: Pick<Offer, "uses">): Missing[] {
  const { view, services } = k;
  const { voice } = view.settings;
  if (!uses.has("listens") && !uses.has("speaks")) return [];
  const isGone = (ids: string[], helpers: string[] = []): boolean => ["missing", "failed", "going"].includes(loadOf(k.models, { ids, helpers }).at);
  const speaker = serviceNow(voice, services, "speaks");
  const mouths = new Map<string, VoiceLanguage[]>();
  for (const l of tableLanguages(voice).filter((l) => speaker === undefined || isKeptLocal(voice, l))) mouths.set(modelHere(voice, "tts", l), [...(mouths.get(modelHere(voice, "tts", l)) ?? []), l]);
  const ears = serviceNow(voice, services, "listens") === undefined ? localNow(view, "listens").filter((id) => isGone([id])) : [];
  const helpers = helpersOf(k);
  return [
    ...(ears.length === 0 ? [] : [{ key: "one-key-ears", text: `${namesOf(view, ears)} is not on this Mac yet, so Engine can't hear you.`, what: namesOf(view, ears), ids: ears, helpers }]),
    ...(ears.length > 0 || !isGone([], helpers) ? [] : [{ key: "one-key-helpers", text: "Engine needs one more download to hear when you talk.", what: "what Engine needs to hear when you talk", ids: [], helpers }]),
    ...[...mouths].filter(([id]) => isGone([id])).map(([id, langs]) => ({
      key: `one-key-voice ${id}`, what: labelOf(view, id), ids: [id], helpers: [],
      text: `${labelOf(view, id)} is not on this Mac yet, so the macOS voice speaks${langs.length === addedLanguages(voice).length ? "" : ` ${listed(langs.map((l) => LANGUAGE_PACKS[l].english))}`}.`,
    })),
  ];
}
