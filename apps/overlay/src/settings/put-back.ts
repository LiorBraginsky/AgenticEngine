import { addedLanguages, DEFAULT_STT, hearsAtLast, isKeptLocal, listensWith, recommendedVoice, setListening, voiceMode, type MyModel } from "@agentic/contracts";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import type { TroubleOf } from "./answers-now.js";
import { bare, capital, downloadText, isVoicePart, TITLES } from "./job-rows.js";
import { doerId, downloadsFor, movesOf, voiceWork } from "./job-switch.js";
import { myModels, restsInUse, talkingRef } from "./my-models.js";
import { DOES, doerOf, isVoiceField, labelOf, PARTS, putBack, rememberingNow, same, serviceNow, thinkingNow, touchedBy, type Fact, type Known, type Part, type Touched, type VoicePart } from "./one-key.js";
import { nameIn, whyMute } from "./service-offer.js";
import type { EngineSettings, VoiceLanguage } from "./types.js";
import { isSpokenByService, listed, modelHere, speaksWith, tableLanguages } from "./voice/choices.js";
import { cloudOf, isConnected } from "./voice/cloud-choice.js";

export interface Step {
  before: EngineSettings;
  after: EngineSettings;
}

interface Stay {
  part: Part;
  why: string | undefined;
}

export interface WayBack {
  next: EngineSettings;
  parts: Part[];
  stays: Stay[];
  older: { part: VoicePart; service: string }[];
  isWhole: boolean;
  isSetupKept: boolean;
  isMemoryKept: boolean;
}

type Read = (s: EngineSettings) => unknown;
type Trails = (read: Read, from?: EngineSettings) => Trail;
type Held = ReadonlySet<Part | "setup">;

interface Trail {
  had: EngineSettings;
  isChanged: boolean;
  isBack: boolean;
  isLater: boolean;
}

const HOLDS: readonly Held[] = Array.from({ length: 2 ** (PARTS.length + 1) }, (_none, bits) => new Set([...PARTS, "setup" as const].filter((_hold, i) => (bits >> i) % 2 === 1))).sort((a, b) => a.size - b.size);
const STORED = { listens: "hear", speaks: "speak" } as const;
const FIELDS: readonly [boolean, Read][] = [[false, (s) => [s.agent, s.models, s.myModels]], [true, ({ voice: v }) => [v.mode, v.cloud, v.stt, v.listen, v.tts]]];

export function withStep(steps: readonly Step[], before: EngineSettings, touched: readonly Touched[]): Step[] {
  const [first, last] = [steps[0], steps.at(-1)];
  const isBack = first !== undefined && last !== undefined && touchedBy(first.before, last.after).length === 0 && steps.every((s, i) => touchedBy(steps[i - 1]?.after ?? s.before, s.before).length === 0);
  const after = structuredClone(before);
  putBack(after, touched.map((t) => ({ ...t, had: t.got })));
  return [...(isBack ? [] : steps), { before: structuredClone(before), after }];
}

const withSettings = (k: Known, settings: EngineSettings): Known => ({ ...k, view: { ...k.view, settings } });

function whoDoes({ view }: Known, part: Part): string {
  return isVoicePart(part) ? doerId(view, part) : ((part === "thinks" ? thinkingNow(view) : rememberingNow(view)) ?? "");
}

function canDo(k: Known, part: Part, troubleOf: TroubleOf): boolean {
  const id = whoDoes(k, part);
  if (id === "") return true;
  if (!isVoicePart(part)) return whyMute(k.view, id, troubleOf) === undefined;
  const { voice } = k.view.settings;
  const by = serviceNow(voice, k.services, part);
  return by !== undefined && isConnected(voice, by) && DOES[part](voice, by);
}

function whyNot(k: Known, had: EngineSettings, part: Part, troubleOf: TroubleOf): string | undefined {
  const before = withSettings(k, had);
  const id = whoDoes(before, part);
  if (isVoicePart(part)) return canDo(before, part, troubleOf) ? undefined : `${doerOf(before, part) ?? id} can't do it now`;
  const why = id === "" ? undefined : whyMute(k.view, id, troubleOf);
  return why === undefined ? undefined : `${nameIn(before.view, id)} can't do it, ${why}`;
}

const stepsFrom = (steps: readonly Step[], from: EngineSettings): readonly Step[] => steps.slice(steps.findIndex((s) => s.before === from));

function trailOf(steps: readonly Step[], now: EngineSettings, read: Read): Trail {
  let had = steps[0]?.before ?? now;
  let got = read(had);
  let isLater = false;
  for (const { before, after } of steps) {
    if (!same(read(before), got)) [had, isLater] = [before, true];
    else if (same(read(had), got)) had = before;
    got = read(after);
  }
  const isKept = same(read(now), got);
  const isChanged = !same(read(had), got);
  return { had, isChanged, isBack: isKept && isChanged, isLater: isLater || !isKept };
}

const listenIn = ({ voice }: EngineSettings, l: VoiceLanguage): string | undefined => (addedLanguages(voice).includes(l) ? listensWith(voice, l) : undefined);

function modelsBack({ view }: Known, next: EngineSettings, trail: Trails): void {
  const listIn = (s: EngineSettings): MyModel[] => myModels({ ...view, settings: s });
  const isIn = (ref: string) => (s: EngineSettings): boolean => listIn(s).some((m) => m.ref === ref);
  const inUse = [talkingRef(view, next), next.models.memory];
  const isGone = ({ ref }: MyModel): boolean => {
    const entry = trail((s) => listIn(s).find((m) => m.ref === ref));
    return entry.isBack && !isIn(ref)(entry.had) && !inUse.includes(ref);
  };
  if (next.myModels === undefined) return;
  next.myModels = next.myModels.filter((m) => !isGone(m));
  const all = trail((s) => s.myModels);
  if (all.isBack && !all.isLater && same(next.myModels, listIn({ ...next, myModels: all.had.myModels }))) putBack(next, [{ field: "myModels", had: all.had.myModels, got: undefined }]);
}

function cloudBack(next: EngineSettings, held: Held, trail: Trails): void {
  const { voice } = next;
  const cloud = { ...cloudOf(voice) };
  for (const part of ["listens", "speaks"] as const) {
    const key = STORED[part];
    const job = trail((s) => s.voice.cloud?.[key]);
    if (!job.isBack || held.has(part)) continue;
    delete cloud[key];
    Object.assign(cloud, structuredClone(job.had.voice.cloud?.[key] === undefined ? {} : { [key]: job.had.voice.cloud[key] }));
  }
  const isNew = (id: string): boolean => {
    const listed = trail((s) => cloudOf(s.voice).services.includes(id));
    return listed.isBack && !cloudOf(listed.had.voice).services.includes(id) && cloud.hear?.service !== id && cloud.speak?.service !== id;
  };
  cloud.services = cloud.services.filter((id) => !isNew(id));
  const before = trail((s) => s.voice.cloud?.localLanguages).had.voice;
  const kept = [...new Set([...(before.cloud?.localLanguages ?? []), ...(cloud.localLanguages ?? [])])].filter((l) => {
    const own = trail((s) => isKeptLocal(s.voice, l));
    const isPickedHere = isKeptLocal(voice, l) && trail((s) => s.voice.tts.languages[l], own.had).isLater;
    return isKeptLocal(own.isBack && !isPickedHere ? own.had.voice : voice, l);
  });
  delete cloud.localLanguages;
  if (kept.length > 0) cloud.localLanguages = kept;
  const all = trail((s) => s.voice.cloud);
  if (same(cloud, { services: [] }) && !all.isLater && all.had.voice.cloud === undefined) delete voice.cloud;
  else if (!same(cloud, voice.cloud)) voice.cloud = cloud;
}

function localBack(next: EngineSettings, now: EngineSettings, trail: Trails): void {
  const { voice } = next;
  for (const l of tableLanguages(now.voice)) {
    const spoken = trail((s) => s.voice.tts.languages[l]);
    if (!spoken.isBack) continue;
    const had = spoken.had.voice.tts.languages[l];
    if (had === undefined) delete voice.tts.languages[l];
    else voice.tts.languages[l] = had;
  }
  const ears = trail((s) => [s.voice.stt, s.voice.listen, addedLanguages(s.voice)]);
  if (!ears.isLater) {
    putBack(next, (["stt", "listen"] as const).map((field) => ({ field, had: ears.had.voice[field], got: undefined })));
    return;
  }
  const back = new Map(addedLanguages(voice).flatMap((l) => {
    const ear = trail((s) => listenIn(s, l));
    const had = ear.isBack ? listenIn(ear.had, l) : undefined;
    return had === undefined ? [] : [[l, had] as const];
  }));
  if (back.size > 0) setListening(voice, (l) => back.get(l) ?? listensWith(now.voice, l));
}

function isPickedSince(next: EngineSettings, seen: readonly EngineSettings[], trail: Trails): boolean {
  const used = seen.map(({ voice }) => voice).filter((v) => voiceMode(v) !== "easy");
  return tableLanguages(next.voice).some((l) => {
    const [mouth, ear] = [speaksWith(next.voice, l), hearsAtLast(next.voice, l)];
    const isSpoken = mouth !== recommendedVoice(l) && used.some((v) => !isSpokenByService(v, l) && speaksWith(v, l) === mouth);
    const isHeard = ear !== DEFAULT_STT && used.some((v) => (voiceMode(v) !== "cloud" || v.cloud?.hear === undefined) && hearsAtLast(v, l) === ear);
    return (isSpoken && trail((s) => [s.voice.tts.languages[l], isKeptLocal(s.voice, l)]).isLater) || (isHeard && trail((s) => listenIn(s, l)).isLater);
  });
}

function setupBack(next: EngineSettings, now: EngineSettings, held: Held, steps: readonly Step[], trail: Trails): boolean {
  const setup = trail((s) => s.voice.mode);
  if (!setup.isBack) return false;
  const since: Trails = (read) => trail(read, setup.had);
  const was = voiceMode(setup.had.voice);
  const needsCloud = voiceMode(now.voice) === "cloud" && (held.has("setup") || (["listens", "speaks"] as const).some((part) => {
    const key = STORED[part];
    return next.voice.cloud?.[key] !== undefined && (held.has(part) || since((s) => s.voice.cloud?.[key]).isLater);
  }));
  const isOwn = was === "easy" && !needsCloud && isPickedSince(next, [...stepsFrom(steps, setup.had).map((s) => s.before), now], since);
  const will = needsCloud ? "cloud" : isOwn ? "manual" : was;
  putBack(next, [{ field: "mode", had: setup.had.voice.mode, got: undefined }]);
  if (voiceMode(next.voice) !== will) next.voice.mode = will;
  return isOwn;
}

export function wayBack(k: Known, steps: readonly Step[], troubleOf: TroubleOf): WayBack | undefined {
  const { view } = k;
  const { settings } = view;
  if (steps.length === 0) return undefined;
  const trail: Trails = (read, from) => trailOf(from === undefined ? steps : stepsFrom(steps, from), settings, read);
  const who = (s: EngineSettings, part: Part): string => whoDoes(withSettings(k, s), part);
  const jobs: Readonly<Record<Part, Trail>> = {
    thinks: trail((s) => [s.agent, s.models.brain]), remembers: trail((s) => s.models.memory),
    listens: trail((s) => s.voice.cloud?.hear), speaks: trail((s) => s.voice.cloud?.speak),
  };
  const attempt = (held: Held): { held: Held; next: EngineSettings; isSetupKept: boolean } => {
    const next = structuredClone(settings);
    if (!held.has("thinks")) {
      const [agent, brain, fast] = [trail((s) => s.agent), trail((s) => s.models.brain), trail((s) => s.models.fast)];
      if (agent.isBack) next.agent = agent.had.agent;
      if (brain.isBack) next.models.brain = brain.had.models.brain;
      if (fast.isBack) next.models.fast = fast.had.models.fast;
    }
    if (!held.has("remembers") && jobs.remembers.isBack) next.models.memory = jobs.remembers.had.models.memory;
    modelsBack(k, next, trail);
    cloudBack(next, held, trail);
    localBack(next, settings, trail);
    return { held, next, isSetupKept: setupBack(next, settings, held, steps, trail) };
  };
  const isRefused = ({ next, held }: ReturnType<typeof attempt>, part: Part): boolean => {
    if (!jobs[part].isBack && !isVoicePart(part)) return false;
    if (who(next, part) === who(settings, part)) return !isVoicePart(part) && restsInUse(view, next);
    if (isVoicePart(part) && who(next, part) === "") return false;
    const follows = part === "remembers" && next.models.memory === null && jobs.thinks.isBack && !held.has("thinks");
    return (!follows && who(next, part) !== who(jobs[part].had, part)) || !canDo(withSettings(k, next), part, troubleOf);
  };
  const found = HOLDS.values().map(attempt).find((tried) => !PARTS.some((part) => isRefused(tried, part)));
  if (found === undefined) return undefined;
  const { held, next, isSetupKept } = found;
  if (touchedBy(settings, next).length === 0) return undefined;
  const isMoved = (p: Part): boolean => (isVoicePart(p) ? !same(voiceWork(settings.voice, p), voiceWork(next.voice, p)) : who(settings, p) !== who(next, p));
  const stays = PARTS.filter((p) => jobs[p].isChanged && !(jobs[p].isBack && !held.has(p)) && who(next, p) !== who(jobs[p].had, p));
  return {
    next, parts: PARTS.filter(isMoved), isSetupKept, isMemoryKept: held.has("remembers") && !stays.includes("remembers"),
    stays: stays.map((part) => ({ part, why: held.has(part) ? whyNot(k, jobs[part].had, part, troubleOf) : undefined })),
    older: (["listens", "speaks"] as const).flatMap((part) => {
      const service = jobs[part].had.voice.cloud?.[STORED[part]]?.service;
      return held.has(part) && !stays.includes(part) && service !== undefined ? [{ part, service }] : [];
    }),
    isWhole: held.size === 0 && FIELDS.every(([isVoice, read]) => !trail(read).isLater || steps.every((s) => touchedBy(s.before, s.after).every((t) => isVoiceField(t.field) !== isVoice))),
  };
}

const titles = (parts: readonly Part[]): string => (parts.length === PARTS.length ? "All four jobs" : listed(parts.map((p) => TITLES[p])));

export function saidBack({ parts }: WayBack): string {
  return parts.length === 0 ? "Your earlier setup is back." : `${titles(parts)} ${parts.length === 1 ? "is" : "are"} back.`;
}

function languagesBack(k: Known, after: Known): Fact[] {
  const voiceOf = ({ view, services }: Known, l: (typeof languages)[number]): string => {
    const { voice } = view.settings;
    return isSpokenByService(voice, l) ? `${serviceNow(voice, services, "speaks")?.label ?? ""}'s voice ${voice.cloud?.speak?.name ?? ""}`.trim() : labelOf(view, modelHere(voice, "tts", l));
  };
  const languages = tableLanguages(after.view.settings.voice);
  return languages.filter((l) => voiceOf(k, l) !== voiceOf(after, l)).map((l) => ({ title: `Speaks ${LANGUAGE_PACKS[l].english}`, text: `${voiceOf(after, l)} instead of ${voiceOf(k, l)}.` }));
}

export function aboutBack(k: Known, { next, parts, stays, older, isWhole, isSetupKept, isMemoryKept }: WayBack): { short: string; facts: Fact[]; notes: string[] } {
  const after = withSettings(k, next);
  const { view, services } = k;
  const jobs = parts.filter((p) => doerOf(k, p) !== doerOf(after, p));
  const gone = myModels(view).filter((m) => !myModels(after.view).some((x) => x.ref === m.ref));
  const { models } = view.settings;
  const { facts, dropped } = movesOf(k, next);
  const downloads = parts.filter(isVoicePart).map((p) => downloadText(p, downloadsFor(k, view.settings.voice, next.voice, p), bare(doerOf(after, p)) ?? "", k.models?.canDownload === true) ?? "");
  const about: Fact[] = [
    ...jobs.map((p) => ({ title: TITLES[p], text: `${capital(doerOf(after, p) ?? "nothing")} instead of ${doerOf(k, p) ?? "nothing"}.` })),
    ...(parts.includes("speaks") && (!jobs.includes("speaks") || isSetupKept) ? languagesBack(k, after) : []),
    ...facts,
    ...(models.memory !== null && next.models.memory === null && talkingRef(after.view) !== null ? [{ title: "Memory", text: "Its setting goes back to Same as talking." }] : []),
    ...gone.map((m) => ({ title: "My models", text: `${nameIn(view, m.ref)} leaves My models.` })),
    ...(stays.length === 0 ? [] : [{ title: "What stays", text: stays.map(({ part }) => `${TITLES[part]}: ${doerOf(after, part) ?? "nothing"}.`).join(" ") }]),
  ];
  return {
    short: parts.length === 0 ? "Your earlier setup goes back" : `${titles(parts)} ${parts.length === 1 ? "goes" : "go"} back`,
    facts: about.length > 0 ? about : [{ title: "Now", text: parts.length === 0 ? "Nothing changes now. Choices you don't use now go back to what they were." : "Each language gets back the model it had." }],
    notes: [
      isWhole ? "" : stays.length === 0 ? "Put back keeps what was changed since." : `Put back leaves ${titles(stays.map(({ part }) => part))} as now.`,
      ...stays.flatMap(({ part, why }) => (why === undefined ? [] : [`${TITLES[part]} can't go back: ${why}.`])),
      ...older.map(({ part, service }) => `Your older choice for ${TITLES[part]}, ${services.find((s) => s.id === service)?.label ?? service}, can't come back while Voice setup stays on Cloud.`),
      isMemoryKept ? `Remembers stays with ${doerOf(k, "remembers") ?? "nothing"}, its setting does not go back to Same as talking.` : "",
      isSetupKept ? "Voice setup will be Manual, not Easy, so the models you picked since stay." : "",
      dropped === undefined ? "" : `Put back drops your ${dropped}.`,
      ...downloads,
    ].filter((t) => t !== ""),
  };
}
