import { addedLanguages, DEFAULT_STT, DEFAULT_VOICE_LANGUAGE, isKeptLocal, recommendedVoice, voiceMode, type MyModel, type ServiceTerms, type VoiceServiceView } from "@agentic/contracts";
import { formatSize, LANGUAGE_PACKS } from "../onboarding/language.js";
import { rankFor } from "../onboarding/model-rank.js";
import type { DropdownOption } from "../ui/index.js";
import { BRAIN_VAR, modelName, myModels, providerOf, talkingRef, talkWith } from "./my-models.js";
import type { EngineSettings, SettingsView, VoiceLanguage, VoiceModelsView } from "./types.js";
import { listed, neededModels, pickListening, speakHere, speaksWith, tableLanguages, type VoiceSettings } from "./voice/choices.js";
import { canHear, canSpeak, cloudOf, connect, hearWith, isConnected, isUnlisted, ownRowLanguages, speakWith, unlistedNote, voiceGoesTo } from "./voice/cloud-choice.js";
import { loadNote, loadOf } from "./voice/load.js";

export const PARTS = ["thinks", "listens", "speaks", "remembers"] as const;
export type Part = (typeof PARTS)[number];
type VoicePart = "listens" | "speaks";

export const MEMORY_VAR = "AGENTIC_MODEL_MEMORY";
const EASY = "easy";
const NOW = "now";
const MODEL = "model ";
const SERVICE = "service ";

export interface Known {
  view: SettingsView;
  services: readonly VoiceServiceView[];
  models: VoiceModelsView | null;
}

export interface Offer {
  service: VoiceServiceView;
  model: MyModel;
  uses: ReadonlySet<Part>;
  can: ReadonlySet<Part>;
}

export interface Choice {
  on: Partial<Record<Part, boolean>>;
  standIn: Partial<Record<VoicePart, string>>;
  languages: Partial<Record<VoiceLanguage, string>>;
}

export const FIRST_CHOICE: Choice = { on: {}, standIn: {}, languages: {} };

const DOES: Readonly<Record<VoicePart, (voice: VoiceSettings, s: VoiceServiceView) => boolean>> = {
  listens: canHear,
  speaks: (voice, s) => canSpeak(voice, s) && s.starter !== undefined,
};
export const speechGoesTo = (service: string): string => `What Engine says aloud goes to ${service}.`;
const CLOUD_PART = { listens: "hear", speaks: "speak" } as const;

function serviceNow(voice: VoiceSettings, services: readonly VoiceServiceView[], part: VoicePart): VoiceServiceView | undefined {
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
  const mine = myModels(view).filter((m) => isOurs(m.ref));
  const first = chat.suggestedModels[0];
  const model = mine.find((m) => m.ref === talkingRef(view)) ?? mine[0] ?? (first === undefined ? undefined : { ref: `${chat.vendor}:${first}`, name: chat.modelNames?.[first] ?? first });
  if (model === undefined || does.length === 0) return undefined;
  const uses = new Set<Part>([
    ...(isOurs(thinkingNow(view)) ? ["thinks" as const] : []),
    ...does.filter((p) => serviceNow(voice, services, p)?.id === service.id),
    ...(isOurs(rememberingNow(view)) ? ["remembers" as const] : []),
  ]);
  const free: Part[] = [...(isForced(view, BRAIN_VAR) ? [] : ["thinks" as const]), ...does, ...(isForced(view, MEMORY_VAR) ? [] : ["remembers" as const])];
  return { service, model, uses, can: new Set(free.filter((p) => !uses.has(p))) };
}

const followsThinking = (view: SettingsView): boolean => view.settings.models.memory === null && talkingRef(view) === null && !isForced(view, MEMORY_VAR);

function isOn(view: SettingsView, offer: Offer, choice: Choice, part: Part): boolean {
  if (!offer.can.has(part)) return false;
  if (part === "remembers" && followsThinking(view) && isOn(view, offer, choice, "thinks")) return true;
  return choice.on[part] ?? part !== "remembers";
}

export const partsOn = (view: SettingsView, offer: Offer, choice: Choice): Part[] => PARTS.filter((p) => isOn(view, offer, choice, p));

interface VoiceChange {
  listens: string;
  speaks: string;
  speaker: VoiceServiceView | undefined;
}

function voiceChange({ view, services }: Known, offer: Offer, choice: Choice): VoiceChange | undefined {
  const { voice } = view.settings;
  if (!isOn(view, offer, choice, "listens") && !isOn(view, offer, choice, "speaks")) return undefined;
  const source = (part: VoicePart): string => {
    if (isOn(view, offer, choice, part)) return SERVICE + offer.service.id;
    const isKept = voiceMode(voice) !== "easy" && (DOES[part](voice, offer.service) || serviceNow(voice, services, part) !== undefined);
    return (DOES[part](voice, offer.service) ? undefined : choice.standIn[part]) ?? (isKept ? NOW : EASY);
  };
  const speaks = source("speaks");
  return { listens: source("listens"), speaks, speaker: services.find((s) => SERVICE + s.id === speaks) };
}

const spokenHere = (voice: VoiceSettings, service: VoiceServiceView | undefined): VoiceLanguage[] =>
  tableLanguages(voice).filter((l) => service === undefined || isKeptLocal(voice, l));

const modelOf = (source: string, usual: string): string | undefined => (source === EASY ? usual : source.startsWith(MODEL) ? source.slice(MODEL.length) : undefined);
const earsOf = (voice: VoiceSettings): string[] => neededModels(voice, "manual").hear;

function setVoice(voice: VoiceSettings, k: Known, offer: Offer, choice: Choice): void {
  const change = voiceChange(k, offer, choice);
  if (change === undefined) return;
  const keeps = (part: VoicePart): boolean => change[part] === NOW && serviceNow(k.view.settings.voice, k.services, part) !== undefined;
  const [keepsEars, keepsMouth] = [keeps("listens"), keeps("speaks")];
  const ears = k.services.find((s) => SERVICE + s.id === change.listens);
  if (!keepsEars) hearWith(voice, ears?.id ?? null);
  const { speaker } = change;
  if (!keepsMouth) speakWith(voice, speaker?.starter === undefined ? null : { service: speaker.id, voice: speaker.starter.id, name: speaker.starter.name });
  for (const s of [ears, speaker]) if (s !== undefined) connect(voice, s.id);
  const hears = modelOf(change.listens, DEFAULT_STT);
  if (hears !== undefined && listed(earsOf(voice)) !== hears) pickListening(voice, tableLanguages(voice), hears);
  for (const l of keepsMouth || speaker !== undefined ? [] : tableLanguages(voice)) {
    const model = modelOf(change.speaks, recommendedVoice(l));
    if (model !== undefined && speaksWith(voice, l) !== model) voice.tts.languages[l] = model;
  }
  for (const l of speaker === undefined ? [] : ownRowLanguages(voice, speaker)) {
    const picked = choice.languages[l];
    if (picked !== undefined) speakHere(voice, l, picked.startsWith(MODEL) ? picked.slice(MODEL.length) : null);
  }
  voice.mode = "cloud";
}

export function applyOffer(next: EngineSettings, k: Known, offer: Offer, choice: Choice): string | undefined {
  const { view } = k;
  const earlier = talkingRef(view);
  const [thinks, remembers] = [isOn(view, offer, choice, "thinks"), isOn(view, offer, choice, "remembers")];
  const refused = thinks ? talkWith(next, view, offer.model) : undefined;
  if (refused !== undefined) return refused;
  if (remembers) next.models.memory = offer.model.ref;
  else if (thinks) next.models.memory ??= earlier;
  setVoice(next.voice, k, offer, choice);
  return undefined;
}

const TOP = ["agent", "models", "myModels"] as const;
const VOICE = ["mode", "cloud", "stt", "listen", "tts"] as const;

export interface Touched {
  field: (typeof TOP)[number] | (typeof VOICE)[number];
  had: unknown;
  got: unknown;
}

const isVoice = (field: Touched["field"]): field is (typeof VOICE)[number] => VOICE.some((v) => v === field);
const read = (s: EngineSettings, field: Touched["field"]): unknown => (isVoice(field) ? s.voice[field] : s[field]);
const inOrder = (_key: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a, inOrder) === JSON.stringify(b, inOrder);

export const touchedBy = (before: EngineSettings, after: EngineSettings): Touched[] =>
  [...TOP, ...VOICE].map((field) => ({ field, had: read(before, field), got: read(after, field) })).filter(({ had, got }) => !same(had, got));

export const isAsApplied = (s: EngineSettings, touched: readonly Touched[]): boolean => touched.length > 0 && touched.every(({ field, got }) => same(read(s, field), got));

export function putBack(next: EngineSettings, touched: readonly Touched[]): void {
  for (const { field, had } of touched) Object.assign(isVoice(field) ? next.voice : next, { [field]: structuredClone(had) });
}

const say = (...sentences: (string | undefined)[]): string => {
  const said = sentences.filter((s) => s !== undefined && s !== "");
  return said.length < 2 ? said.join("") : `${said.join(". ")}.`;
};

const labelOf = (view: SettingsView, id: string): string => (view.catalog.voiceModels.find((m) => m.id === id)?.label ?? id).replace(/ \([^)]*\)$/, "");
const namesOf = (view: SettingsView, ids: readonly string[]): string => listed([...new Set(ids.map((id) => labelOf(view, id)))]);

function localNow(view: SettingsView, part: VoicePart): string[] {
  const { voice } = view.settings;
  return neededModels(voice, voiceMode(voice) === "easy" ? "easy" : "manual")[CLOUD_PART[part]];
}

function nowName({ view, services }: Known, part: Part): string | undefined {
  if (part === "listens" || part === "speaks") return serviceNow(view.settings.voice, services, part)?.label ?? `${namesOf(view, localNow(view, part))} on this Mac`;
  const ref = part === "thinks" ? thinkingNow(view) : rememberingNow(view);
  return ref === null ? undefined : (myModels(view).find((m) => m.ref === ref)?.name ?? modelName(view, ref));
}

function newName({ service, model }: Offer, part: Part): string {
  if (part === "listens") return service.label;
  return part === "speaks" ? `${service.label}'s voice ${service.starter?.name ?? ""}` : model.name;
}

const FORCED: Partial<Record<Part, string>> = {
  thinks: `${BRAIN_VAR} is set on this Mac, so it decides which model answers`,
  remembers: `${MEMORY_VAR} is set on this Mac, so it decides which model remembers`,
};

export interface PartRow {
  id: string;
  title: string;
  line: string;
  short: string;
  now?: string;
  isUnder?: true;
  isOn?: boolean;
  pick?: { value: string; options: DropdownOption[] };
}

const TITLES: Readonly<Record<Part, string>> = { thinks: "Thinks", listens: "Listens", speaks: "Speaks", remembers: "Remembers" };
const SENDS: Readonly<Record<Part, string>> = { thinks: "Sends messages, rules and memory", listens: "Sends your voice", speaks: "Sends Engine's answers", remembers: "Sends talks and facts" };
const GETS: Readonly<Record<VoicePart, string>> = { listens: "gets your voice", speaks: "gets Engine's answers" };
const LACKS: Readonly<Record<VoicePart, string>> = { listens: "can't listen", speaks: "can't speak" };

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const keepsDoing = (now = ""): string => `${now} keeps doing this`;
const MANUAL_TOO = "In Voice, Manual will use it too";

function toGet({ models }: Known, ids: readonly string[], helpers: readonly string[] = []): string | undefined {
  const load = loadOf(models, { ids, helpers });
  return load.at === "missing" || load.at === "failed" ? `${formatSize(load.mb)} to download` : undefined;
}

const helpersOf = ({ models }: Known): string[] => models?.helpers.map((x) => x.id) ?? [];

function usualNote({ models }: Known, ids: readonly string[]): string {
  const load = loadOf(models, { ids });
  return load.at === "missing" || load.at === "failed" ? "Not downloaded yet" : loadNote(load) || "On this Mac";
}

const modelOption = (k: Known, id: string): DropdownOption => ({ value: MODEL + id, label: labelOf(k.view, id), note: usualNote(k, [id]) });

function isOnMac({ models }: Known, id: string): boolean {
  const { at } = loadOf(models, { ids: [id] });
  return at === "here" || at === "builtin";
}

function standIns(k: Known, offer: Offer, part: VoicePart, picked: string): DropdownOption[] {
  const { view, services } = k;
  const { voice } = view.settings;
  const languages = tableLanguages(voice);
  const usual = part === "listens" ? [DEFAULT_STT] : [...new Set(languages.map(recommendedVoice))];
  const local = localNow(view, part);
  const now = serviceNow(voice, services, part);
  const ranked = rankFor(view.catalog.voiceModels, part === "listens" ? "stt" : DEFAULT_VOICE_LANGUAGE, languages).filter((m) => languages.every((l) => m.languages.includes(l)));
  const others = services.filter((s) => s.id !== offer.service.id && s.id !== now?.id && isConnected(voice, s) && DOES[part](voice, s));
  const isApart = now === undefined && !same(local, usual) && !ranked.some((m) => same(local, [m.id]));
  return [
    ...(now === undefined ? [] : [{ value: NOW, label: now.label, note: part === "listens" ? voiceGoesTo(now.label) : speechGoesTo(now.label) }]),
    { value: EASY, label: namesOf(view, usual), note: usualNote(k, usual) },
    ...(isApart ? [{ value: NOW, label: namesOf(view, local), note: "As in Manual now" }] : []),
    ...ranked.filter((m) => !(usual.length === 1 && usual[0] === m.id) && (isOnMac(k, m.id) || picked === MODEL + m.id)).map((m) => modelOption(k, m.id)),
    ...others.map((s) => ({ value: SERVICE + s.id, label: s.label, note: part === "listens" ? voiceGoesTo(s.label) : speechGoesTo(s.label) })),
  ];
}

export function partRows(k: Known, offer: Offer, choice: Choice): PartRow[] {
  const { view } = k;
  const { service } = offer;
  const { voice } = view.settings;
  const change = voiceChange(k, offer, choice);
  const after = structuredClone(voice);
  setVoice(after, k, offer, choice);
  const nowSpeaks = serviceNow(after, k.services, "speaks");
  const here = change === undefined ? [] : spokenHere(after, nowSpeaks);
  const isWritten = (part: VoicePart): boolean => (part === "listens" ? !same(earsOf(voice), earsOf(after)) : here.some((l) => speaksWith(voice, l) !== speaksWith(after, l)));
  const idsAfter = (part: VoicePart): string[] => {
    if (change === undefined || serviceNow(after, k.services, part) !== undefined) return [];
    return part === "listens" ? earsOf(after) : [...new Set(here.map((l) => speaksWith(after, l)))];
  };
  const standInNotes = (part: VoicePart): (string | undefined)[] => [isWritten(part) ? MANUAL_TOO : undefined, toGet(k, idsAfter(part))];

  function switched(part: Part): PartRow {
    const now = nowName(k, part);
    const on = isOn(view, offer, choice, part);
    const row = { id: part, title: TITLES[part], short: SENDS[part], ...(now === undefined ? {} : { now }) };
    const offered = `${newName(offer, part)}${now === undefined ? "" : ` instead of ${now}`}`;
    if (part === "remembers" && followsThinking(view) && on) return { ...row, short: "Follows the model that thinks", line: `${offer.model.name}. It follows the model that thinks` };
    if (part === "listens" && on) {
      const size = toGet(k, [], helpersOf(k));
      return { ...row, isOn: on, short: size === undefined ? row.short : `Sends voice. ${size}`, line: say(offered, size && `Engine needs ${size} to hear when you talk`) };
    }
    if ((part === "listens" || part === "speaks") && !on && change !== undefined) {
      const [table, size] = standInNotes(part);
      return { ...row, isOn: on, short: size === undefined ? row.short : `Stays here. ${size}`, line: say(offered, table === undefined && size === undefined ? undefined : keepsDoing(now), table, size) };
    }
    return { ...row, isOn: on, line: offered };
  }

  function lacking(part: VoicePart): PartRow {
    const line = `${service.label} ${LACKS[part]}`;
    const short = capital(LACKS[part]);
    if (change === undefined) return { id: part, title: TITLES[part], short, line: say(line, keepsDoing(nowName(k, part))) };
    const [table, size] = standInNotes(part);
    const another = k.services.find((s) => SERVICE + s.id === change[part])?.label ?? (change[part] === NOW ? serviceNow(voice, k.services, part)?.label : undefined);
    return { id: part, title: TITLES[part], short: `${short}. ${another === undefined ? (size ?? "This does it instead") : `${another} ${GETS[part]}`}`, line: say(`${line}, so this does`, table, size), pick: { value: change[part], options: standIns(k, offer, part, change[part]) } };
  }

  function languageRow(l: VoiceLanguage, speaker: VoiceServiceView): PartRow {
    const model = isKeptLocal(after, l) ? speaksWith(after, l) : undefined;
    const locals = rankFor(view.catalog.voiceModels, l, tableLanguages(voice)).filter((m) => isOnMac(k, m.id) || m.id === model || m.id === recommendedVoice(l));
    const own = { value: SERVICE + speaker.id, label: `${speaker.label}'s voice ${speaker.starter?.name ?? ""}`, note: speechGoesTo(speaker.label) };
    const note = isUnlisted(speaker, l) ? unlistedNote(speaker.label) : undefined;
    const line = model === undefined ? say(note, `Its voice speaks it${note === undefined ? "" : " anyway"}`) : say(note, "This speaks it", speaksWith(voice, l) === model ? undefined : MANUAL_TOO, toGet(k, [model]));
    const size = model === undefined ? undefined : toGet(k, [model]);
    const short = `${note === undefined ? "" : "Not listed. "}${size ?? (model === undefined ? "Its voice speaks it" : "This speaks it")}`;
    return { id: l, title: LANGUAGE_PACKS[l].english, line, short, isUnder: true, pick: { value: model === undefined ? own.value : MODEL + model, options: [own, ...locals.map((m) => modelOption(k, m.id))] } };
  }

  return PARTS.flatMap((part): PartRow[] => {
    const isVoicePart = part === "listens" || part === "speaks";
    const row = offer.uses.has(part) ? { id: part, title: TITLES[part], short: SENDS[part], now: nowName(k, part) ?? service.label, line: `${nowName(k, part) ?? service.label} does this already` }
      : isVoicePart && !DOES[part](voice, service) ? lacking(part)
      : offer.can.has(part) ? switched(part)
      : { id: part, title: TITLES[part], short: "An environment variable decides this", line: FORCED[part] ?? "" };
    const { speaker } = change ?? {};
    return [row, ...(part === "speaks" && speaker !== undefined ? ownRowLanguages(voice, speaker).map((l) => languageRow(l, speaker)) : [])];
  });
}

export interface Fact {
  title: string;
  text: string;
}

export interface Consent {
  sent: string;
  facts: Fact[];
  terms: (ServiceTerms & { label: string })[];
}

const SENT: Readonly<Record<Part, string>> = { thinks: "your messages", listens: "your voice", speaks: "what Engine says aloud", remembers: "the talks and facts Engine remembers" };

export const whenItThinks = (view: SettingsView, isMemoryApart: boolean): Fact[] => [
  { title: "When it thinks", text: `With your messages go your rules, what Engine remembers about you and your past days, and what it reads to answer${isMemoryApart ? ", even with Remembers off" : ""}.` },
  { title: "Tasks and rituals", text: "Tasks and rituals use the model that thinks, so what they read goes there too." },
  ...(view.settings.voice.enabled ? [{ title: "People or a TV nearby", text: "While Engine listens, words it hears from other people or a TV can go there as text too." }] : []),
];

export function consentFor(k: Known, offer: Offer, choice: Choice): Consent {
  const on = partsOn(k.view, offer, choice);
  if (on.length === 0) return { sent: "Nothing is switched on, so nothing goes anywhere.", facts: [], terms: [] };
  const { label } = offer.service;
  const change = voiceChange(k, offer, choice);
  const another = (part: VoicePart): VoiceServiceView | undefined => k.services.find((s) => s.id !== offer.service.id && SERVICE + s.id === change?.[part]);
  const [ears, speaker] = [another("listens"), another("speaks")];
  const isMany = on.length > 1 || on[0] === "thinks" || on[0] === "remembers";
  const facts: Fact[] = [
    ...(on.includes("thinks") ? whenItThinks(k.view, offer.can.has("remembers") && !on.includes("remembers")) : []),
    ...(change !== undefined && !k.view.settings.voice.enabled ? [{ title: "While Voice is off", text: "Voice is off now. Listening and speaking start when Voice is on." }] : []),
    { title: "Before you press", text: "Nothing changes until you press the button." },
  ];
  return {
    sent: [
      `${capital(listed(on.map((p) => SENT[p])))} will go to ${label} and ${isMany ? "are" : "is"} paid with your key.`,
      ...(ears === undefined ? [] : [voiceGoesTo(ears.label)]),
      ...(speaker === undefined ? [] : [speechGoesTo(speaker.label)]),
    ].join(" "),
    facts,
    terms: [...new Set([offer.service, ears, speaker])].flatMap((s) => (s?.terms === undefined ? [] : [{ ...s.terms, label: s.label }])),
  };
}

export function doesNow(view: SettingsView, { uses }: Offer): string {
  const { enabled } = view.settings.voice;
  const verbs = (isVoicePart: boolean): string => listed(PARTS.filter((p) => uses.has(p) && isVoicePart === (!enabled && (p === "listens" || p === "speaks"))));
  const [does, waits] = [verbs(false), verbs(true)];
  return [does && `${capital(does)} for you.`, waits && `${capital(waits)} when Voice is on.`].filter((t) => t !== "").join(" ");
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
  for (const l of spokenHere(voice, speaker)) mouths.set(speaksWith(voice, l), [...(mouths.get(speaksWith(voice, l)) ?? []), l]);
  const ears = serviceNow(voice, services, "listens") === undefined ? earsOf(voice).filter((id) => isGone([id])) : [];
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
