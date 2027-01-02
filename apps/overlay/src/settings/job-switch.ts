import { DEFAULT_STT, isRetired, recommendedVoice, voiceMode, type MyModel, type VoiceMode, type VoiceServiceView } from "@agentic/contracts";
import { formatSize } from "../onboarding/language.js";
import type { TroubleOf } from "./answers-now.js";
import { BRAIN_VAR, isOfProvider, keyOf, losesKey, myModels, pausedText, talkingRef, talkWith } from "./my-models.js";
import { DOES, helpersOf, isAsApplied, isForced, labelOf, MEMORY_VAR, PARTS, putBack, rememberingNow, same, serviceNow, thinkingNow, type Fact, type Known, type Offer, type Part, type Touched, type VoicePart } from "./one-key.js";
import { nameIn, offerOf, whyMute } from "./service-offer.js";
import { addServer, SERVER_TAKEN, serverOf } from "./setup-servers.js";
import type { EngineSettings, SettingsView } from "./types.js";
import { isSpokenByService, listed, modelHere, neededModels, pickListening, resumedBy, speaksWith, tableLanguages, type VoiceSettings } from "./voice/choices.js";
import { cloudOf, hearWith, isConnected, speakWith, voiceToStart } from "./voice/cloud-choice.js";
import { cutShortIn, loadOf } from "./voice/load.js";
import { SETUPS } from "./voice/setup.js";

const NOT_READ = "Engine can't read this key now.";
const NO_ONE = "No other model can answer you. Choose one on the page Thinks first.";
const NO_MEMORY = "No other model can remember. Get one on the page Thinks first.";

const VOICE_PARTS = ["listens", "speaks"] as const;

export interface JobPress {
  part: Part;
  on: boolean;
}

export type Earlier = Partial<Record<Part, readonly EngineSettings[]>> & { off?: Partial<Record<Part, readonly string[]>>; setup?: VoiceMode };

export interface Change {
  parts: readonly Part[];
  touched: readonly Touched[];
}

export interface Context {
  earlier: Earlier;
  last: { press: JobPress; touched: readonly Touched[] } | undefined;
  troubleOf: TroubleOf;
}

export function voiceWork(voice: VoiceSettings, part: VoicePart): unknown {
  const languages = tableLanguages(voice);
  if (part === "speaks") return languages.map((l) => (isSpokenByService(voice, l) ? voice.cloud?.speak : modelHere(voice, "tts", l)));
  const service = voiceMode(voice) === "cloud" ? cloudOf(voice).hear : undefined;
  return service ?? [neededModels(voice, voiceMode(voice)).hear, languages.map((l) => modelHere(voice, "stt", l))];
}

export function takenBack(now: EngineSettings, { parts, touched }: Change): EngineSettings | undefined {
  if (!isAsApplied(now, touched)) return undefined;
  const back = structuredClone(now);
  putBack(back, touched);
  if (back.myModels?.some((m) => m.paused === true && [back.models.brain, back.models.memory].includes(m.ref)) === true) return undefined;
  return VOICE_PARTS.every((p) => parts.includes(p) || same(voiceWork(now.voice, p), voiceWork(back.voice, p))) ? back : undefined;
}

const hasNoKey = ({ view }: Known, service: VoiceServiceView | undefined): boolean => view.status.keys.some((key) => key.provider === service?.keyProvider && key.state === "missing");

export function undoOf(k: Known, change: Change): EngineSettings | undefined {
  const { settings } = k.view;
  const back = takenBack(settings, change);
  if (back === undefined || losesKey(k.view, back)) return undefined;
  return VOICE_PARTS.some((p) => serviceNow(settings.voice, k.services, p) !== serviceNow(back.voice, k.services, p) && hasNoKey(k, serviceNow(back.voice, k.services, p))) ? undefined : back;
}

function hearHere(voice: VoiceSettings, model: string): void {
  if (!same(neededModels(voice, "manual").hear, [model])) pickListening(voice, tableLanguages(voice), model);
}

function speakAsEasy(voice: VoiceSettings): void {
  for (const l of tableLanguages(voice)) if (speaksWith(voice, l) !== recommendedVoice(l)) voice.tts.languages[l] = recommendedVoice(l);
}

function voiceOn(voice: VoiceSettings, k: Known, { service }: Offer, part: VoicePart, earlier: Earlier): void {
  const was = voiceMode(voice);
  if (part === "listens") {
    if (was === "easy") speakAsEasy(voice);
    if (was !== "cloud") speakWith(voice, null);
    hearWith(voice, service.id);
  } else {
    if (was === "easy") hearHere(voice, DEFAULT_STT);
    if (was !== "cloud") hearWith(voice, null);
    const start = voiceToStart(voice, service);
    const before = latestFirst(earlier, "speaks").find((s) => doerId(k.view, "speaks", s) === service.id)?.voice.cloud?.speak;
    speakWith(voice, before ?? (start === undefined ? null : { service: service.id, voice: start.id, name: start.name }));
  }
  voice.mode = "cloud";
}

const ownerOf = (view: SettingsView, ref: string): string => keyOf(view, ref)?.provider ?? ref;

export function doerId(view: SettingsView, part: Part, settings = view.settings): string {
  if (part === "listens" || part === "speaks") return (voiceMode(settings.voice) === "cloud" ? cloudOf(settings.voice)[part === "listens" ? "hear" : "speak"]?.service : undefined) ?? "";
  const now = { ...view, settings };
  const ref = part === "thinks" ? thinkingNow(now) : rememberingNow(now);
  return ref === null ? "" : ownerOf(now, ref);
}

export function seeView(earlier: Earlier, was: SettingsView, is: SettingsView): void {
  for (const part of PARTS) {
    const now = doerId(is, part);
    if (doerId(was, part) !== now) earlier[part] = [...(earlier[part] ?? []).filter((s) => doerId(is, part, s) !== now), was.settings];
    earlier.off = { ...earlier.off, [part]: (earlier.off?.[part] ?? []).filter((id) => id !== now) };
  }
  const setup = voiceMode(was.settings.voice);
  if (setup !== "cloud") earlier.setup = setup;
}

export function sawOff(earlier: Earlier, view: SettingsView, part: Part, before: EngineSettings): void {
  const id = doerId(view, part, before);
  if (id !== doerId(view, part)) earlier.off = { ...earlier.off, [part]: [...(earlier.off?.[part] ?? []), id] };
}

const isOff = ({ off }: Earlier, part: Part, id: string): boolean => off?.[part]?.includes(id) === true;
const latestFirst = (earlier: Earlier, part: Part): EngineSettings[] => [...(earlier[part] ?? [])].reverse();

const canAnswer = (view: SettingsView, provider: string, ref: string, troubleOf: TroubleOf): boolean => !isOfProvider(view, provider, ref) && whyMute(view, ref, troubleOf) === undefined;

export function thinksInstead(view: SettingsView, provider: string, { earlier, troubleOf }: Pick<Context, "earlier" | "troubleOf">): MyModel | undefined {
  const mine = myModels(view).filter((m) => canAnswer(view, provider, m.ref, troubleOf) && !isOff(earlier, "thinks", ownerOf(view, m.ref)));
  const before = latestFirst(earlier, "thinks").map((s) => talkingRef(view, s)).find((ref) => mine.some((m) => m.ref === ref));
  return mine.find((m) => m.ref === before) ?? mine[0];
}

function remembersInstead(view: SettingsView, provider: string, { earlier, troubleOf }: Context): string | null | undefined {
  const isFree = (ref: string): boolean => canAnswer(view, provider, ref, troubleOf) && !isOff(earlier, "remembers", ownerOf(view, ref));
  const before = latestFirst(earlier, "remembers").map((settings) => rememberingNow({ ...view, settings })).find((ref) => ref !== null && isFree(ref));
  if (isOfProvider(view, provider, thinkingNow(view))) return before ?? myModels(view).find((m) => isFree(m.ref))?.ref;
  return before === undefined || before === talkingRef(view) ? null : before;
}

function voiceOff(voice: VoiceSettings, k: Known, part: VoicePart, earlier: Earlier): void {
  const doerIn = (s: EngineSettings): VoiceServiceView | undefined => serviceNow(s.voice, k.services, part);
  const before = latestFirst(earlier, part).find((s) => {
    const by = doerIn(s);
    return by === undefined ? doerId(k.view, part, s) === "" : isConnected(voice, by) && DOES[part](voice, by) && !isOff(earlier, part, by.id);
  });
  const by = before === undefined ? undefined : doerIn(before);
  if (part === "listens") hearWith(voice, by?.id ?? null);
  else speakWith(voice, by === undefined ? null : (before?.voice.cloud?.speak ?? null));
  if (by === undefined && before !== undefined && voiceMode(before.voice) === "easy") {
    if (part === "listens") hearHere(voice, DEFAULT_STT);
    else speakAsEasy(voice);
  }
  leaveCloud(voice, earlier.setup);
}

function leaveCloud(voice: VoiceSettings, before: VoiceMode | undefined): void {
  const { hear, speak } = cloudOf(voice);
  if (hear !== undefined || speak !== undefined || before === undefined) return;
  voice.mode = before === "easy" && !same(neededModels(voice, "manual"), neededModels(voice, "easy")) ? "manual" : before;
}

const followsInto = ({ models }: EngineSettings, view: SettingsView, ref: string): boolean => models.memory === null && thinkingNow(view) === ref;

function switchOn(next: EngineSettings, k: Known, offer: Offer, part: Part, earlier: Earlier): string | undefined {
  if (part === "listens" || part === "speaks") voiceOn(next.voice, k, offer, part, earlier);
  else if (offer.model === undefined) return NOT_READ;
  else if (offer.model.paused === true) return pausedText(offer.model.name);
  else if (part === "remembers") next.models.memory = followsInto(next, k.view, offer.model.ref) ? null : offer.model.ref;
  else return talkWith(next, k.view, offer.model);
  return undefined;
}

function switchOff(next: EngineSettings, k: Known, provider: string, part: Part, context: Context): string | undefined {
  if (part === "listens" || part === "speaks") voiceOff(next.voice, k, part, context.earlier);
  else if (part === "remembers") {
    if (next.models.memory === null && !isOfProvider(k.view, provider, thinkingNow(k.view))) return undefined;
    const ref = remembersInstead(k.view, provider, context);
    next.models.memory = ref ?? null;
    return ref === undefined ? NO_MEMORY : undefined;
  } else {
    const model = thinksInstead(k.view, provider, context);
    return model === undefined ? NO_ONE : talkWith(next, k.view, model);
  }
  return undefined;
}

export function pressJob(next: EngineSettings, k: Known, provider: string, press: JobPress, context: Context): string | undefined {
  const { part, on } = press;
  if (on && !addServer(next, serverOf(provider, k.view))) return SERVER_TAKEN;
  const ready = { ...k, view: { ...k.view, settings: structuredClone(next) } };
  const offer = offerOf(ready, provider);
  if (offer === undefined) return NOT_READ;
  const { last } = context;
  const exact = last?.press.part === part && last.press.on !== on ? undoOf(ready, { parts: [part], touched: last.touched }) : undefined;
  const refused = on ? switchOn(next, ready, offer, part, context.earlier) : switchOff(next, ready, provider, part, context);
  if (refused !== undefined || exact === undefined) return refused;
  if (doerId(k.view, part, exact) === doerId(k.view, part, next)) Object.assign(next, exact);
  return undefined;
}

export function giveBack(next: EngineSettings, k: Known, provider: string, parts: readonly Part[], context: Context): void {
  for (const part of parts) switchOff(next, { ...k, view: { ...k.view, settings: structuredClone(next) } }, provider, part, context);
}

export function giveJobs(next: EngineSettings, k: Known, provider: string, parts: readonly Part[], context: Context): string | undefined {
  for (const part of parts) {
    const refused = pressJob(next, k, provider, { part, on: true }, context);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

export interface Downloads {
  ids: string[];
  helpers: string[];
  size: string | undefined;
  isGoing: boolean;
}

export function downloadsFor(k: Known, before: VoiceSettings, after: VoiceSettings, part: Part | undefined): Downloads {
  const needs = (v: VoiceSettings): string[] => Object.values(neededModels(v, voiceMode(v))).flat();
  const had = needs(before);
  const wanted = [...new Set([...needs(after).filter((id) => !had.includes(id)), ...resumedBy(after, cutShortIn(k.models?.states ?? {}))])];
  const helpers = part === "listens" ? helpersOf(k) : [];
  const states = k.models?.states ?? {};
  const load = loadOf(k.models, { ids: wanted, helpers });
  const isLacking = (id: string): boolean => ["missing", "failed"].includes(states[id]?.state ?? "") && !isRetired(id);
  return { ids: wanted.filter(isLacking), helpers: helpers.filter(isLacking), size: load.at === "missing" || load.at === "failed" ? formatSize(load.mb) : undefined, isGoing: load.at === "going" };
}

const isManualRewritten = (before: VoiceSettings, after: VoiceSettings): boolean =>
  !same([neededModels(before, "manual").hear, before.tts.languages], [neededModels(after, "manual").hear, after.tts.languages]);

interface Moves {
  facts: Fact[];
  dropped: string | undefined;
}

export function movesOf(k: Known, next: EngineSettings): Moves {
  const { view, services } = k;
  const { settings } = view;
  const [was, will] = [voiceMode(settings.voice), voiceMode(next.voice)];
  const { hear, speak } = cloudOf(settings.voice);
  const serviceLabel = (id: string): string => services.find((s) => s.id === id)?.label ?? id;
  const lost = was === "cloud" || will !== "cloud" ? [] : [
    ...(hear !== undefined && cloudOf(next.voice).hear === undefined ? [`older choice for Listens, ${serviceLabel(hear.service)}`] : []),
    ...(speak !== undefined && cloudOf(next.voice).speak === undefined ? [`older choice for Speaks, ${speak.name} from ${serviceLabel(speak.service)}`] : []),
  ];
  const added = (next.myModels ?? []).filter((m) => !myModels(view).some((had) => had.ref === m.ref));
  const thinks = talkingRef(view, next);
  const isMemoryMoved = settings.models.memory === null && next.models.memory === null && !isForced(view, MEMORY_VAR) && !isForced(view, BRAIN_VAR) && thinks !== null && thinks !== talkingRef(view);
  const tables = [...new Set([...neededModels(next.voice, "manual").hear, ...neededModels(next.voice, "manual").speak])].filter((id) => !Object.values(neededModels(settings.voice, "manual")).flat().includes(id));
  return {
    dropped: lost.length === 0 ? undefined : listed(lost),
    facts: [
      ...(was === will ? [] : [{ title: "Voice setup", text: `Voice setup moves from ${SETUPS[was].label} to ${SETUPS[will].label}.` }]),
      ...(tables.length > 0 && isManualRewritten(settings.voice, next.voice) && will !== "easy" ? [{ title: "Manual", text: `In Voice, Manual will use ${listed(tables.map((id) => labelOf(view, id)))} too.` }] : []),
      ...(isMemoryMoved ? [{ title: "Memory", text: `Memory follows the model that thinks, so ${nameIn({ ...view, settings: next }, thinks)} remembers too.` }] : []),
      ...added.map((m) => ({ title: "My models", text: `${m.name} joins My models.` })),
    ],
  };
}
