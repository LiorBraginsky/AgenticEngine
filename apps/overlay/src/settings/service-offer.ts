import { voiceMode, type SpeechModel, type VoiceServiceView } from "@agentic/contracts";
import { isKeylessServer, pageOf, serverNameOf, serviceAt, type Service, type ServiceRow } from "./model-service.js";
import { BRAIN_VAR, defaultRef, isChosen, keyOf, modelName, myModels, pickOwn, problemOf, providerOf } from "./my-models.js";
import { consentFor, DOES, isForced, KEY_PAYS, MEMORY_VAR, offerFor, PARTS, rememberingNow, serviceNow, speechGoesTo, thinkingNow, whenItThinks, type Consent, type Fact, type Known, type Offer, type Part } from "./one-key.js";
import { doTasks } from "./model-state.js";
import { testAgent, type TroubleOf } from "./answers-now.js";
import { parseRef } from "./refs.js";
import type { KeyTrouble } from "./remote-models.js";
import type { SettingsView } from "./types.js";
import { listed } from "./voice/choices.js";
import { troubleOf } from "./voice/service-trouble.js";
import { abilitiesOf, cloudOf, isConnected, isListed, serviceIdOf, voiceGoesTo, voicePageId } from "./voice/cloud-choice.js";

const TROUBLES: Readonly<Record<KeyTrouble["kind"], string>> = { key_refused: "its key was refused", no_credit: "its account has no credit left" };

const isVoice = (part: Part): boolean => part === "listens" || part === "speaks";

export const hasChat = (view: SettingsView, s: Pick<VoiceServiceView, "keyProvider">): boolean => view.catalog.providers.some((p) => p.keyProvider !== undefined && p.keyProvider === s.keyProvider);

export const voiceServices = ({ view, services }: Known): VoiceServiceView[] => services.filter((s) => !hasChat(view, s));

export const pageIdOf = (view: SettingsView, s: Pick<VoiceServiceView, "id" | "keyProvider">): string => (s.keyProvider !== undefined && hasChat(view, s) ? s.keyProvider : voicePageId(s.id));

export const voiceServiceAt = (k: Known, id: string): VoiceServiceView | undefined => voiceServices(k).find((s) => voicePageId(s.id) === id);

export const isVoicePage = ({ view }: Known, id: string): boolean => id.startsWith(voicePageId("")) && !view.catalog.providers.some((p) => p.keyProvider === id);

export function voiceRows(k: Known, isRead: boolean): { row: ServiceRow; problem: string | undefined }[] {
  const { voice } = k.view.settings;
  const known = voiceServices(k).filter((s) => isListed(voice, s.id));
  const gone = isRead ? cloudOf(voice).services.filter((id) => !k.services.some((s) => s.id === id)) : [];
  return [
    ...known.map((s) => ({ id: voicePageId(s.id), problem: troubleOf(voice, s) || undefined })),
    ...gone.map((id) => ({ id: voicePageId(id), problem: "Not in this Engine version" })),
  ].map(({ id, problem }) => ({ row: { ...voiceServiceOf(k, id), id }, problem }));
}

export function voiceConnectRows(k: Known): { id: string; service: Service; sub: string }[] {
  const rows = voiceServices(k).filter((s) => !isListed(k.view.settings.voice, s.id))
    .map((s) => ({ id: voicePageId(s.id), service: voiceServiceOf(k, voicePageId(s.id)), sub: s.custom === true ? "Your own server for voice" : abilitiesOf(s), isOwn: s.custom === true }));
  return [...rows.filter((r) => !r.isOwn), ...rows.filter((r) => r.isOwn)];
}

export function canLine({ view, services }: Known, id: string): string | undefined {
  if (!view.catalog.providers.some((p) => p.keyProvider === id)) return undefined;
  const own = services.find((s) => s.keyProvider === id && s.custom !== true);
  return capital(listed(["thinks", ...(own?.hears === true ? ["listens"] : []), ...(own?.speaks === true ? ["speaks"] : [])]));
}

export function voiceServiceOf(k: Known, id: string): Service {
  const service = voiceServiceAt(k, id);
  return { name: service?.label ?? serviceIdOf(id), mark: service?.custom === true ? "plug" : "wave" };
}

export function serviceIn(k: Known, id: string): Service {
  return isVoicePage(k, id) ? voiceServiceOf(k, id) : serviceAt(k.view, id);
}

export function named(view: SettingsView, services: readonly VoiceServiceView[]): VoiceServiceView[] {
  const isGone = (provider: string): boolean => view.status.keys.some((k) => k.provider === provider && k.state === "missing");
  return services.map((s) => (hasChat(view, s) && s.keyProvider !== undefined ? { ...s, label: serviceAt(view, s.keyProvider).name, ...(isGone(s.keyProvider) ? { key: "missing" as const } : {}) } : s));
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
  const model = pickOwn(view, isOurs) ?? (suggested === undefined ? undefined : { ref: suggested, name: modelName(view, suggested) });
  if (model === undefined) return undefined;
  const does = (part: Part): boolean => isOurs(part === "thinks" ? thinkingNow(view) : rememberingNow(view));
  const parts = [["thinks", BRAIN_VAR], ["remembers", MEMORY_VAR]] as const;
  return {
    service: { id: provider, label: serviceAt(view, provider).name, hears: false, speaks: false, listsVoices: false, key: "present", connected: false, keyProvider: provider },
    model,
    uses: new Set(parts.flatMap(([part]) => (does(part) ? [part] : []))),
    can: new Set(parts.flatMap(([part, forced]) => (does(part) || model.paused === true || isForced(view, forced) ? [] : [part]))),
  };
}

function voiceOffer(k: Known, id: string): Offer | undefined {
  const { voice } = k.view.settings;
  const service = voiceServiceAt(k, id);
  if (service === undefined || !isConnected(voice, service)) return undefined;
  const parts = ["listens", "speaks"] as const;
  const uses = new Set<Part>(parts.filter((p) => serviceNow(voice, k.services, p)?.id === service.id));
  return { service, uses, can: new Set<Part>(parts.filter((p) => !uses.has(p) && DOES[p](voice, service))) };
}

export const offerOf = (k: Known, provider: string): Offer | undefined => offerFor(k, provider) ?? voiceOffer(k, provider) ?? thinkingOffer(k.view, provider);

export const partsOf = ({ service, model }: Offer): Part[] => PARTS.filter((p) => (isVoice(p) ? service.hears || service.speaks : model !== undefined));

export const nameIn = (view: SettingsView, ref: string): string => myModels(view).find((m) => m.ref === ref)?.name ?? modelName(view, ref);

export function answersInstead(view: SettingsView): string {
  const now = thinkingNow(view);
  const talks = now === null || !isChosen(view) ? "The model you choose will answer you." : `The model you choose will answer you instead of ${nameIn(view, now)}.`;
  return view.settings.models.memory === null ? `${talks} Memory follows it.` : talks;
}

const isWithKey = (view: SettingsView, id: string, ref: string | null): boolean => ref !== null && keyOf(view, ref)?.provider === id;

export function whyMute(view: SettingsView, ref: string, troubleOf: TroubleOf): string | undefined {
  if (myModels(view).find((m) => m.ref === ref)?.paused === true) return "it is paused";
  const key = keyOf(view, ref);
  if (key?.state === "missing") return "it has no key";
  if (problemOf(view, ref) !== undefined || providerOf(view, ref)?.comingSoon === true) return "its service is not connected";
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
  if (offer?.model === undefined || offer.model.paused === true) return { lines: ["Then you choose the model that answers you."], facts: [], terms: [] };
  const { sent, facts, terms } = consentFor(ready, offer, view.settings.models.memory === null ? ["thinks", "remembers"] : ["thinks"]);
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

export const partsOnPlan = (view: SettingsView, id: string): Part[] => [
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
  if (plan === "with key") return `When it ${listed(partsOnPlan(view, id))}, your plan pays. For the rest, any cost goes to your key.`;
  if (plan === "alone") return `What ${name} does for you is paid by your plan.`;
  return `Any cost of what ${name} does for you goes to your key. Engine can't see if your key is on a free plan.`;
}

export const payerLine = (view: SettingsView, id: string, name: string): string => (planUse(view, id) === "none" ? KEY_PAYS : whoPays(view, id, name));

function isOurs(view: SettingsView, id: string, ref: string | null): boolean {
  if (ref === null) return false;
  const server = serverNameOf(view, id);
  if (server !== undefined) return parseRef(ref)?.endpoint === server;
  return keyOf(view, ref)?.provider === id || isPlan(view, id, ref);
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function usedParts(k: Known, id: string): Part[] {
  const { view } = k;
  const voice = (offerFor(k, id) ?? voiceOffer(k, id))?.uses;
  return PARTS.filter((part) => (isVoice(part) ? voice?.has(part) === true : isOurs(view, id, part === "thinks" ? thinkingNow(view) : rememberingNow(view))));
}

const onlyTasks = ({ view }: Known, id: string): boolean => !isOurs(view, id, thinkingNow(view)) && doTasks(view).some((m) => isOurs(view, id, m.ref));

export function doesLine(k: Known, id: string): string {
  const { settings } = k.view;
  const parts = usedParts(k, id).filter((p) => p !== "remembers" || settings.models.memory !== null);
  const waits = settings.voice.enabled ? [] : parts.filter(isVoice);
  const tasks = onlyTasks(k, id) ? ["does tasks"] : [];
  const said = [listed([...parts.filter((p) => !waits.includes(p)), ...tasks]), waits.length === 0 ? "" : `${listed(waits)} when Voice is on`];
  return said.filter((t) => t !== "").map(capital).join(". ") || (isKeylessServer(k.view, id) ? "Not used now" : "Connected, not used now");
}

const SENT: Readonly<Record<Part, string>> = { thinks: "your messages, your rules and what Engine remembers", listens: "your voice", speaks: "what Engine says aloud", remembers: "the talks and facts Engine remembers" };

export function sentNow(k: Known, id: string): string {
  const parts = usedParts(k, id).filter((p, _at, all) => p !== "remembers" || !all.includes("thinks"));
  const { voice } = k.view.settings;
  const isVoiceUnread = k.services.length === 0 && voiceMode(voice) === "cloud" && (voice.cloud?.hear ?? voice.cloud?.speak) !== undefined;
  const sent = [...parts.map((p) => SENT[p]), ...(onlyTasks(k, id) ? ["the background tasks it does, with all they read"] : [])];
  const now = sent.length === 0 ? [] : [`${capital(sent.join(", and "))}.`];
  if (isVoiceUnread) return [...now, "Engine can't read now which service gets your voice or speaks, so it may be this one."].join(" ");
  return now[0] ?? "Nothing now. Engine does not use this service.";
}

export const termsOf = ({ services }: Known, id: string): Consent["terms"][number] | undefined => {
  const service = services.find((s) => s.keyProvider === id && s.custom !== true);
  return service?.terms === undefined ? undefined : { ...service.terms, label: service.label };
};

export const VOICE_OFF = "Voice is off now. Listening and speaking start when Voice is on.";

function voiceGets(k: Known, id: string, { label, hears, speaks, custom, terms }: VoiceServiceView): Pick<Consent, "facts" | "terms"> {
  return {
    facts: [
      { title: "Now", text: sentNow(k, id) },
      ...(hears ? [{ title: "When it listens", text: voiceGoesTo(label) }] : []),
      ...(speaks ? [{ title: "When it speaks", text: speechGoesTo(label) }] : []),
      ...(k.view.settings.voice.enabled ? [] : [{ title: "While Voice is off", text: VOICE_OFF }]),
      ...(custom === true ? [] : [{ title: "Who pays", text: whoPays(k.view, id, label) }]),
    ],
    terms: terms === undefined ? [] : [{ ...terms, label }],
  };
}

export function whatItGets(k: Known, id: string, troubleOf: TroubleOf): Pick<Consent, "facts" | "terms"> {
  const { view } = k;
  const only = voiceServiceAt(k, id);
  if (only !== undefined) return voiceGets(k, id, only);
  const { name } = serviceAt(view, id);
  const offer = offerOf(k, id);
  const before = offer === undefined ? beforeKey(k, id, troubleOf) : undefined;
  const service = k.services.find((s) => s.keyProvider === id && s.custom !== true);
  const plan = planUse(view, id);
  const facts: Fact[] = [
    { title: "Now", text: sentNow(k, id) },
    ...(before === undefined ? [] : [{ title: "When you connect", text: before.lines.join(" ") }]),
    ...(before?.facts ?? []),
    ...whenItThinks(view, offer !== undefined && !offer.uses.has("remembers")),
    ...(service?.hears === true && plan !== "alone" ? [{ title: "When it listens", text: voiceGoesTo(name) }] : []),
    ...(service?.speaks === true && plan !== "alone" ? [{ title: "When it speaks", text: speechGoesTo(name) }] : []),
    ...((service?.hears === true || service?.speaks === true) && plan !== "alone" && !view.settings.voice.enabled ? [{ title: "While Voice is off", text: VOICE_OFF }] : []),
    { title: "When it does tasks", text: `The task and everything it reads go to ${name}.` },
    { title: "When it remembers", text: `The talks and facts Engine remembers go to ${name}.` },
    { title: "Who pays", text: whoPays(view, id, name) },
    ...(plan === "none" ? [] : [{ title: "Data terms of your plan", text: planTerms(name) }]),
  ];
  const own = termsOf(k, id);
  return { facts: facts.filter((f, at) => facts.findIndex((x) => x.title === f.title) === at), terms: plan === "alone" || own === undefined ? [] : [own] };
}
