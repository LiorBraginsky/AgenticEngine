import { DEFAULT_STT, recommendedVoice, voiceMode, type MyModel, type VoiceMode } from "@agentic/contracts";
import { formatSize } from "../onboarding/language.js";
import type { TroubleOf } from "./answers-now.js";
import { keyOf, myModels, talkingRef, talkWith } from "./my-models.js";
import { DOES, helpersOf, isAsApplied, labelOf, PARTS, putBack, rememberingNow, same, serviceNow, thinkingNow, type Fact, type Known, type Offer, type Part, type Touched, type VoicePart } from "./one-key.js";
import { nameIn, offerOf, whyMute } from "./service-offer.js";
import { addServer, SERVER_TAKEN, serverOf } from "./setup-servers.js";
import type { EngineSettings, SettingsView } from "./types.js";
import { listed, neededModels, pickListening, resumedBy, speaksWith, tableLanguages, type VoiceSettings } from "./voice/choices.js";
import { cloudOf, connect, hearWith, isConnected, speakWith } from "./voice/cloud-choice.js";
import { cutShortIn, loadOf } from "./voice/load.js";
import { SETUPS } from "./voice/setup.js";

const NOT_READ = "Engine can't read this key now.";
const NO_ONE = "No other model can answer you. Choose one on the page Thinks first.";

export interface JobPress {
  part: Part;
  on: boolean;
}

export type Earlier = Partial<Record<Part, EngineSettings>> & { setup?: VoiceMode };

export interface Context {
  earlier: Earlier;
  last: { press: JobPress; touched: readonly Touched[] } | undefined;
  troubleOf: TroubleOf;
}

function hearHere(voice: VoiceSettings, model: string): void {
  if (!same(neededModels(voice, "manual").hear, [model])) pickListening(voice, tableLanguages(voice), model);
}

function speakAsEasy(voice: VoiceSettings): void {
  for (const l of tableLanguages(voice)) if (speaksWith(voice, l) !== recommendedVoice(l)) voice.tts.languages[l] = recommendedVoice(l);
}

function voiceOn(voice: VoiceSettings, { service }: Offer, part: VoicePart): void {
  const was = voiceMode(voice);
  if (part === "listens") {
    if (was === "easy") speakAsEasy(voice);
    if (was !== "cloud") speakWith(voice, null);
    hearWith(voice, service.id);
  } else {
    if (was === "easy") hearHere(voice, DEFAULT_STT);
    if (was !== "cloud") hearWith(voice, null);
    speakWith(voice, service.starter === undefined ? null : { service: service.id, voice: service.starter.id, name: service.starter.name });
  }
  connect(voice, service.id);
  voice.mode = "cloud";
}

function thinkWith(next: EngineSettings, view: SettingsView, model: MyModel): string | undefined {
  const now = talkingRef(view);
  const refused = talkWith(next, view, model);
  if (refused === undefined) next.models.memory ??= now;
  return refused;
}

const isOf = (view: SettingsView, provider: string, ref: string): boolean => keyOf(view, ref)?.provider === provider;
const canAnswer = (view: SettingsView, provider: string, ref: string, troubleOf: TroubleOf): boolean => !isOf(view, provider, ref) && whyMute(view, ref, troubleOf) === undefined;

export function thinksInstead(view: SettingsView, provider: string, { earlier, troubleOf }: Pick<Context, "earlier" | "troubleOf">): MyModel | undefined {
  const before = earlier.thinks === undefined ? null : talkingRef(view, earlier.thinks);
  const mine = myModels(view).filter((m) => canAnswer(view, provider, m.ref, troubleOf));
  return mine.find((m) => m.ref === before) ?? mine[0];
}

function remembersInstead(view: SettingsView, provider: string, { earlier, troubleOf }: Context): string | null {
  const before = earlier.remembers === undefined ? null : rememberingNow({ ...view, settings: earlier.remembers });
  return before === null || before === talkingRef(view) || !canAnswer(view, provider, before, troubleOf) ? null : before;
}

function voiceOff(voice: VoiceSettings, k: Known, part: VoicePart, earlier: Earlier): void {
  const before = earlier[part]?.voice;
  const by = before === undefined ? undefined : serviceNow(before, k.services, part);
  const isBack = by !== undefined && isConnected(voice, by) && DOES[part](voice, by);
  if (part === "listens") hearWith(voice, isBack ? by.id : null);
  else speakWith(voice, isBack ? (before?.cloud?.speak ?? null) : null);
  if (!isBack && before !== undefined && voiceMode(before) === "easy") {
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

function switchOn(next: EngineSettings, { view }: Known, offer: Offer, part: Part): string | undefined {
  if (part === "listens" || part === "speaks") voiceOn(next.voice, offer, part);
  else if (part === "remembers") next.models.memory = offer.model.ref;
  else return thinkWith(next, view, offer.model);
  return undefined;
}

function switchOff(next: EngineSettings, k: Known, provider: string, part: Part, context: Context): string | undefined {
  if (part === "listens" || part === "speaks") voiceOff(next.voice, k, part, context.earlier);
  else if (part === "remembers") next.models.memory = remembersInstead(k.view, provider, context);
  else {
    const model = thinksInstead(k.view, provider, context);
    return model === undefined ? NO_ONE : thinkWith(next, k.view, model);
  }
  return undefined;
}

function doerKey(view: SettingsView, part: Part, settings = view.settings): string {
  if (part === "listens" || part === "speaks") return (voiceMode(settings.voice) === "cloud" ? cloudOf(settings.voice)[part === "listens" ? "hear" : "speak"]?.service : undefined) ?? "";
  const now = { ...view, settings };
  const ref = part === "thinks" ? thinkingNow(now) : rememberingNow(now);
  return ref === null ? "" : ref;
}

function isSameDoer(before: SettingsView, after: SettingsView, part: Part): boolean {
  const [was, is] = [doerKey(before, part), doerKey(after, part)];
  if (was === is || part === "listens" || part === "speaks") return was === is;
  const key = keyOf(before, was)?.provider;
  return key !== undefined && key === keyOf(after, is)?.provider;
}

export function seeView(earlier: Earlier, was: SettingsView, is: SettingsView): void {
  for (const part of PARTS) if (!isSameDoer(was, is, part)) earlier[part] = was.settings;
  const setup = voiceMode(was.settings.voice);
  if (setup !== "cloud") earlier.setup = setup;
}

export function pressJob(next: EngineSettings, k: Known, provider: string, press: JobPress, context: Context): string | undefined {
  const { part, on } = press;
  if (on && !addServer(next, serverOf(provider, k.view))) return SERVER_TAKEN;
  const ready = { ...k, view: { ...k.view, settings: structuredClone(next) } };
  const offer = offerOf(ready, provider);
  if (offer === undefined) return NOT_READ;
  if (on) return switchOn(next, ready, offer, part);
  const { last } = context;
  const exact = last?.press.part === part && last.press.on && isAsApplied(next, last.touched) ? structuredClone(next) : undefined;
  const refused = switchOff(next, ready, provider, part, context);
  if (refused !== undefined || exact === undefined || last === undefined) return refused;
  putBack(exact, last.touched);
  if (doerKey(k.view, part, exact) === doerKey(k.view, part, next)) Object.assign(next, exact);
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
  const isLacking = (id: string): boolean => ["missing", "failed"].includes(states[id]?.state ?? "");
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
  const memory = next.models.memory;
  const tables = [...new Set([...neededModels(next.voice, "manual").hear, ...neededModels(next.voice, "manual").speak])].filter((id) => !Object.values(neededModels(settings.voice, "manual")).flat().includes(id));
  return {
    dropped: lost.length === 0 ? undefined : listed(lost),
    facts: [
      ...(was === will ? [] : [{ title: "Voice setup", text: `Voice setup moves from ${SETUPS[was].label} to ${SETUPS[will].label}.` }]),
      ...(tables.length > 0 && isManualRewritten(settings.voice, next.voice) && will !== "easy" ? [{ title: "Manual", text: `In Voice, Manual will use ${listed(tables.map((id) => labelOf(view, id)))} too.` }] : []),
      ...(settings.models.memory === null && memory !== null && memory === talkingRef(view) ? [{ title: "Memory", text: `Memory stays with ${nameIn(view, memory)}. Its setting changes from Same as talking to ${nameIn(view, memory)}.` }] : []),
      ...added.map((m) => ({ title: "My models", text: `${m.name} joins My models.` })),
    ],
  };
}
