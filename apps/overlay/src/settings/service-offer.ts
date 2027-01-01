import { voiceMode, type SpeechModel, type VoiceMode, type VoiceServiceView } from "@agentic/contracts";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { pageOf, serviceAt, type Service } from "./model-service.js";
import { BRAIN_VAR, defaultRef, isChosen, keyOf, modelName, myModels, problemOf, providerOf, talkingRef } from "./my-models.js";
import { applyOffer, consentFor, FIRST_CHOICE, isForced, MEMORY_VAR, offerFor, PARTS, partsOn, rememberingNow, speechGoesTo, thinkingNow, whenItThinks, type Choice, type Consent, type Fact, type Known, type Offer, type Part } from "./one-key.js";
import { testAgent, type TroubleOf } from "./answers-now.js";
import { parseRef } from "./refs.js";
import type { KeyTrouble } from "./remote-models.js";
import { addServer, SERVER_TAKEN, serverOf } from "./setup-servers.js";
import type { EngineSettings, SettingsView } from "./types.js";
import { listed } from "./voice/choices.js";
import { voiceGoesTo } from "./voice/cloud-choice.js";
import { SETUPS } from "./voice/setup.js";

const TROUBLES: Readonly<Record<KeyTrouble["kind"], string>> = { key_refused: "its key was refused", no_credit: "its account has no credit left" };
export const VOICE_SETUP = "Voice setup";
const NOT_READ = "Engine can't read this key now.";

const isVoice = (part: Part): boolean => part === "listens" || part === "speaks";

export const hasChat = (view: SettingsView, s: VoiceServiceView): boolean => view.catalog.providers.some((p) => p.keyProvider !== undefined && p.keyProvider === s.keyProvider);

export const voiceServices = ({ view, services }: Known): VoiceServiceView[] => services.filter((s) => s.custom !== true && !hasChat(view, s));

export function named(view: SettingsView, services: readonly VoiceServiceView[]): VoiceServiceView[] {
  return services.map((s) => (hasChat(view, s) && s.keyProvider !== undefined ? { ...s, label: serviceAt(view, s.keyProvider).name } : s));
}

export function speechService(view: SettingsView, services: readonly VoiceServiceView[], { via }: SpeechModel): Service {
  if (via === undefined) return { name: "On this Mac", local: true };
  const provider = services.find((s) => s.label === via)?.keyProvider;
  return provider !== undefined && view.catalog.providers.some((p) => p.keyProvider === provider) ? serviceAt(view, provider) : { name: via };
}

function thinkingOffer(view: SettingsView, provider: string): Offer | undefined {
  if (!view.status.keys.some((k) => k.provider === provider && k.state === "present")) return undefined;
  const isOurs = (ref: string | null): boolean => ref !== null && keyOf(view, ref)?.provider === provider;
  const chat = view.catalog.providers.find((p) => p.keyProvider === provider && p.connection === "api-key" && p.comingSoon !== true);
  const [first] = chat?.suggestedModels ?? [];
  const suggested = chat === undefined || first === undefined ? undefined : `${chat.vendor}:${first}${chat.endpoint === undefined ? "" : `@${chat.endpoint.name}`}`;
  const mine = myModels(view).filter((m) => isOurs(m.ref));
  const model = mine.find((m) => m.ref === talkingRef(view)) ?? mine[0] ?? (suggested === undefined ? undefined : { ref: suggested, name: modelName(view, suggested) });
  if (model === undefined) return undefined;
  const does = (part: Part): boolean => isOurs(part === "thinks" ? thinkingNow(view) : rememberingNow(view));
  const parts = [["thinks", BRAIN_VAR], ["remembers", MEMORY_VAR]] as const;
  return {
    service: { id: provider, label: serviceAt(view, provider).name, hears: false, speaks: false, listsVoices: false, key: "present", connected: false, keyProvider: provider },
    model,
    uses: new Set(parts.flatMap(([part]) => (does(part) ? [part] : []))),
    can: new Set(parts.flatMap(([part, forced]) => (does(part) || isForced(view, forced) ? [] : [part]))),
  };
}

export const offerOf = (k: Known, provider: string): Offer | undefined => offerFor(k, provider) ?? thinkingOffer(k.view, provider);

export const partsOf = ({ service }: Offer): Part[] => PARTS.filter((p) => !isVoice(p) || service.hears || service.speaks);

export function applyService(next: EngineSettings, k: Known, provider: string, choice: Choice): string | undefined {
  if (!addServer(next, serverOf(provider, k.view))) return SERVER_TAKEN;
  const ready = { ...k, view: { ...k.view, settings: structuredClone(next) } };
  const offer = offerOf(ready, provider);
  return offer === undefined ? NOT_READ : applyOffer(next, ready, offer, choice);
}

const nameIn = (view: SettingsView, ref: string): string => myModels(view).find((m) => m.ref === ref)?.name ?? modelName(view, ref);

export function movesOf(k: Known, provider: string, choice: Choice): Fact[] {
  const { view } = k;
  const { settings } = view;
  const next = structuredClone(settings);
  if (applyService(next, k, provider, choice) !== undefined) return [];
  const setups = [settings, next].map((s): VoiceMode => voiceMode(s.voice));
  const [was = "easy", will = "easy"] = setups;
  const added = (next.myModels ?? []).filter((m) => !myModels(view).some((had) => had.ref === m.ref));
  const kept = next.models.memory;
  return [
    ...(was === will ? [] : [{ title: VOICE_SETUP, text: `Voice setup moves from ${SETUPS[was].label} to ${SETUPS[will].label}.` }]),
    ...(settings.models.memory === null && kept !== null && kept === talkingRef(view) ? [{ title: "Memory", text: `Memory stays with ${nameIn(view, kept)}. Its setting changes from Same as talking to ${nameIn(view, kept)}.` }] : []),
    ...added.map((m) => ({ title: "My models", text: `${m.name} joins My models.` })),
  ];
}

export function answersInstead(view: SettingsView): string {
  const now = thinkingNow(view);
  const talks = now === null || !isChosen(view) ? "The model you choose will answer you." : `The model you choose will answer you instead of ${nameIn(view, now)}.`;
  return view.settings.models.memory === null ? `${talks} Memory follows it.` : talks;
}

const isWithKey = (view: SettingsView, id: string, ref: string | null): boolean => ref !== null && keyOf(view, ref)?.provider === id;

function whyMute(view: SettingsView, ref: string, troubleOf: TroubleOf): string | undefined {
  const key = keyOf(view, ref);
  if (key?.state === "missing") return "it has no key";
  if (problemOf(view, ref) !== undefined) return "its service is not connected";
  if (key === undefined) return undefined;
  if (key.state !== "present") return "Engine can't read its key";
  const trouble = troubleOf(key.provider);
  return trouble === undefined ? undefined : TROUBLES[trouble];
}

export function answersAfter(view: SettingsView, id: string, { isUnchecked, troubleOf }: { isUnchecked: boolean; troubleOf: TroubleOf }): string {
  const now = thinkingNow(view);
  if (now === null || !isChosen(view)) return "";
  const name = nameIn(view, now);
  const why = whyMute(view, now, troubleOf);
  const isOther = keyOf(view, now)?.provider !== id && parseRef(now)?.vendor !== id;
  if (why !== undefined) return `${name} is ${isOther ? "still " : ""}set to answer you, but ${why}. Nothing answers you until you ${why === TROUBLES.no_credit ? "add credit or " : ""}switch the model.`;
  if (isOther) return `${name} stays the model that answers you.`;
  return `${name} ${isUnchecked ? "is set to answer you" : "answers you now"}.`;
}

export interface Before {
  lines: string[];
  facts: Fact[];
  terms: Consent["terms"];
}

export function beforeKey(k: Known, id: string, troubleOf: TroubleOf): Before {
  const { view } = k;
  const now = thinkingNow(view);
  if (now !== null && isChosen(view) && !isWithKey(view, id, now)) {
    const why = whyMute(view, now, troubleOf);
    const line = why === undefined
      ? `${nameIn(view, now)} stays the model that answers you. Connecting changes nothing else.`
      : `${nameIn(view, now)} is set to answer you, but ${why}, so nothing answers you now. Connecting does not switch the model. You can do that next.`;
    return { lines: [line], facts: [], terms: [] };
  }
  const free = { ...view.settings, agent: "llm" as const, models: { ...view.settings.models, brain: null } };
  const keys = view.status.keys.map((key) => (key.provider === id ? { ...key, state: "present" as const } : key));
  const ready = { ...k, view: { ...view, settings: free, status: { ...view.status, keys, running: { ...view.status.running, brain: { ref: null, error: "" } } } } };
  const offer = offerOf(ready, id);
  if (offer === undefined) return { lines: ["Then you choose the model that answers you."], facts: [], terms: [] };
  const { sent, facts, terms } = consentFor(ready, offer, { ...FIRST_CHOICE, on: { thinks: true, listens: false, speaks: false, remembers: view.settings.models.memory === null } });
  const name = now !== null && isWithKey(view, id, now) ? nameIn(view, now) : offer.model.name;
  return { lines: [`${name} will answer you. ${sent}`], facts, terms };
}

export function keyToFix(view: SettingsView, troubleOf: TroubleOf): string | undefined {
  if (testAgent(view) !== undefined) return undefined;
  const now = thinkingNow(view);
  const ref = now ?? defaultRef(view);
  const key = ref === null ? undefined : keyOf(view, ref);
  if (ref === null || key === undefined || (now === null && key.state === "missing")) return undefined;
  const canCheck = providerOf(view, ref)?.account !== undefined;
  return key.state !== "present" || !canCheck || troubleOf(key.provider) === "key_refused" ? pageOf(view, { ref }) : undefined;
}

function isPlan(view: SettingsView, id: string, ref: string | null): boolean {
  const entry = ref === null ? undefined : providerOf(view, ref);
  return entry?.connection === "sign-in" && serviceAt(view, id).name === serviceAt(view, entry.vendor).name;
}

const partsOnPlan = (view: SettingsView, id: string): Part[] => [
  ...(isPlan(view, id, thinkingNow(view)) ? ["thinks" as const] : []),
  ...(isPlan(view, id, rememberingNow(view)) ? ["remembers" as const] : []),
];

export type PlanUse = "none" | "alone" | "with key";

export function planUse(view: SettingsView, id: string): PlanUse {
  if (partsOnPlan(view, id).length === 0) return "none";
  return (view.status.keys.find((k) => k.provider === id)?.state ?? "missing") === "missing" ? "alone" : "with key";
}

export const planTerms = (name: string): string => `Engine hasn't read the data terms of your ${name} plan, so it can't say what ${name} keeps or who reads it. Look in its own terms before you send anything personal.`;

function whoPays(view: SettingsView, id: string, name: string): string {
  const plan = planUse(view, id);
  if (plan === "with key") return `When it ${listed(partsOnPlan(view, id))}, your plan pays. For the rest, your key pays.`;
  return `What ${name} does for you is paid ${plan === "alone" ? "by your plan" : "with your key"}.`;
}

function isOurs(view: SettingsView, id: string, ref: string | null): boolean {
  if (ref === null) return false;
  if (id === CUSTOM_ENDPOINT) return parseRef(ref)?.endpoint === CUSTOM_ENDPOINT;
  return keyOf(view, ref)?.provider === id || isPlan(view, id, ref);
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function usedParts(k: Known, id: string): Part[] {
  const { view } = k;
  const voice = offerFor(k, id)?.uses;
  return PARTS.filter((part) => (isVoice(part) ? voice?.has(part) === true : isOurs(view, id, part === "thinks" ? thinkingNow(view) : rememberingNow(view))));
}

export function doesLine(k: Known, id: string): string {
  const { settings } = k.view;
  const parts = usedParts(k, id).filter((p) => p !== "remembers" || settings.models.memory !== null);
  const waits = settings.voice.enabled ? [] : parts.filter(isVoice);
  const said = [listed(parts.filter((p) => !waits.includes(p))), waits.length === 0 ? "" : `${listed(waits)} when Voice is on`];
  return said.filter((t) => t !== "").map(capital).join(". ") || "Connected, not used now";
}

const SENT: Readonly<Record<Part, string>> = { thinks: "your messages, your rules and what Engine remembers", listens: "your voice", speaks: "what Engine says aloud", remembers: "the talks and facts Engine remembers" };

export function sentNow(k: Known, id: string): string {
  const parts = usedParts(k, id).filter((p, _at, all) => p !== "remembers" || !all.includes("thinks"));
  const { voice } = k.view.settings;
  const isVoiceUnread = k.services.length === 0 && voiceMode(voice) === "cloud" && (voice.cloud?.hear ?? voice.cloud?.speak) !== undefined;
  const now = parts.length === 0 ? [] : [`${capital(parts.map((p) => SENT[p]).join(", and "))}.`];
  if (isVoiceUnread) return [...now, "Engine can't read now which service gets your voice or speaks, so it may be this one."].join(" ");
  return now[0] ?? "Nothing now. Engine does not use this service.";
}

export const termsOf = ({ services }: Known, id: string): Consent["terms"][number] | undefined => {
  const service = services.find((s) => s.keyProvider === id && s.custom !== true);
  return service?.terms === undefined ? undefined : { ...service.terms, label: service.label };
};

export function whatItGets(k: Known, id: string, { choice, troubleOf }: { choice: Choice | undefined; troubleOf: TroubleOf }): Pick<Consent, "facts" | "terms"> {
  const { view } = k;
  const { name } = serviceAt(view, id);
  const offer = offerOf(k, id);
  const before = offer === undefined ? beforeKey(k, id, troubleOf) : undefined;
  const consent = offer === undefined || choice === undefined || partsOn(view, offer, choice).length === 0 ? undefined : consentFor(k, offer, choice);
  const service = k.services.find((s) => s.keyProvider === id && s.custom !== true);
  const plan = planUse(view, id);
  const facts: Fact[] = [
    { title: "Now", text: sentNow(k, id) },
    ...(consent === undefined ? [] : [{ title: "After you press", text: consent.sent }]),
    ...(before === undefined ? [] : [{ title: "When you connect", text: before.lines.join(" ") }]),
    ...(consent?.facts ?? before?.facts ?? []),
    ...whenItThinks(view, offer?.can.has("remembers") === true),
    ...(service?.hears === true && plan !== "alone" ? [{ title: "When it listens", text: voiceGoesTo(name) }] : []),
    ...(service?.speaks === true && plan !== "alone" ? [{ title: "When it speaks", text: speechGoesTo(name) }] : []),
    { title: "When it remembers", text: `The talks and facts Engine remembers go to ${name}.` },
    { title: "Who pays", text: whoPays(view, id, name) },
    ...(plan === "none" ? [] : [{ title: "Data terms of your plan", text: planTerms(name) }]),
  ];
  const own = termsOf(k, id);
  return { facts: facts.filter((f, at) => facts.findIndex((x) => x.title === f.title) === at), terms: plan === "alone" ? [] : (consent?.terms ?? (own === undefined ? [] : [own])) };
}
