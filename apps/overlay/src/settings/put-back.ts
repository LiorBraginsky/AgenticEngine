import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { bare, capital, downloadText, isVoicePart, TITLES } from "./job-rows.js";
import { doerId, downloadsFor, movesOf, pressJob, voiceWork, type Context } from "./job-switch.js";
import { myModels, talkingRef } from "./my-models.js";
import { DOES, doerOf, isVoiceField, labelOf, PARTS, putBack, rememberingNow, same, serviceNow, thinkingNow, touchedBy, type Fact, type Known, type Part, type Touched } from "./one-key.js";
import { nameIn, offerOf, whyMute } from "./service-offer.js";
import type { EngineSettings } from "./types.js";
import { isSpokenByService, listed, modelHere, tableLanguages } from "./voice/choices.js";
import { isConnected } from "./voice/cloud-choice.js";

export interface Step {
  before: EngineSettings;
  after: EngineSettings;
}

export interface WayBack {
  next: EngineSettings;
  parts: Part[];
  stays: Part[];
  isWhole: boolean;
}

const KINDS = [{ isVoice: false, parts: ["thinks", "remembers"] }, { isVoice: true, parts: ["listens", "speaks"] }] as const;

export function withStep(steps: readonly Step[], before: EngineSettings, touched: readonly Touched[]): Step[] {
  const [first, last] = [steps[0], steps.at(-1)];
  const isBack = first !== undefined && last !== undefined && touchedBy(first.before, last.after).length === 0;
  const after = structuredClone(before);
  putBack(after, touched.map((t) => ({ ...t, had: t.got })));
  return [...(isBack ? [] : steps), { before: structuredClone(before), after }];
}

const withSettings = (k: Known, settings: EngineSettings): Known => ({ ...k, view: { ...k.view, settings } });

function whoDoes({ view }: Known, part: Part): string {
  return isVoicePart(part) ? doerId(view, part) : ((part === "thinks" ? thinkingNow(view) : rememberingNow(view)) ?? "");
}

function canDo(k: Known, part: Part, { troubleOf }: Pick<Context, "troubleOf">): boolean {
  const id = whoDoes(k, part);
  if (id === "") return true;
  if (!isVoicePart(part)) return whyMute(k.view, id, troubleOf) === undefined;
  const { voice } = k.view.settings;
  const by = serviceNow(voice, k.services, part);
  return by !== undefined && isConnected(voice, by) && DOES[part](voice, by);
}

export function wayBack(k: Known, provider: string, steps: readonly Step[], context: Context): WayBack | undefined {
  const { settings } = k.view;
  const [first, last] = [steps[0], steps.at(-1)];
  if (first === undefined || last === undefined) return undefined;
  const who = (s: EngineSettings, part: Part): string => whoDoes(withSettings(k, s), part);
  const hadBy = (part: Part): string => {
    const since = steps.findLastIndex((s, i) => i === 0 || who(s.before, part) !== who(steps[i - 1]?.after ?? s.before, part));
    return who(steps[since]?.before ?? first.before, part);
  };
  let next = structuredClone(settings);
  let isWhole = true;
  const stays: Part[] = [];
  for (const { isVoice, parts } of KINDS) {
    const moved = (a: EngineSettings, b: EngineSettings): Touched[] => touchedBy(a, b).filter((t) => isVoiceField(t.field) === isVoice);
    if (steps.every((s) => moved(s.before, s.after).length === 0)) continue;
    const exact = structuredClone(next);
    putBack(exact, moved(first.before, settings));
    const isUntouched = steps.every((s, i) => moved(s.after, steps[i + 1]?.before ?? settings).length === 0);
    if (isUntouched && parts.every((p) => who(exact, p) === who(settings, p) || canDo(withSettings(k, exact), p, context))) {
      next = exact;
      continue;
    }
    isWhole = false;
    for (const part of parts) {
      const [had, now] = [hadBy(part), who(next, part)];
      if (had === now || had === who(last.after, part)) continue;
      const trial = structuredClone(next);
      const from = withSettings(k, next);
      const isOn = offerOf(from, provider)?.uses.has(part) !== true;
      const isBack = now === who(last.after, part) && pressJob(trial, from, provider, { part, on: isOn }, { ...context, last: undefined }) === undefined && who(trial, part) === had;
      if (isBack) next = trial;
      else stays.push(part);
    }
  }
  if (touchedBy(settings, next).length === 0) return undefined;
  const isMoved = (p: Part): boolean => (isVoicePart(p) ? !same(voiceWork(settings.voice, p), voiceWork(next.voice, p)) : who(settings, p) !== who(next, p));
  return { next, parts: PARTS.filter(isMoved), stays, isWhole };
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

export function aboutBack(k: Known, { next, parts, stays, isWhole }: WayBack): { short: string; facts: Fact[]; notes: string[] } {
  const after = withSettings(k, next);
  const { view } = k;
  const jobs = parts.filter((p) => doerOf(k, p) !== doerOf(after, p));
  const gone = myModels(view).filter((m) => !myModels(after.view).some((x) => x.ref === m.ref));
  const { models } = view.settings;
  const { facts, dropped } = movesOf(k, next);
  const downloads = parts.filter(isVoicePart).map((p) => downloadText(p, downloadsFor(k, view.settings.voice, next.voice, p), bare(doerOf(after, p)) ?? "", k.models?.canDownload === true) ?? "");
  return {
    short: parts.length === 0 ? "Your earlier setup goes back" : `${titles(parts)} ${parts.length === 1 ? "goes" : "go"} back`,
    facts: [
      ...jobs.map((p) => ({ title: TITLES[p], text: `${capital(doerOf(after, p) ?? "nothing")} instead of ${doerOf(k, p) ?? "nothing"}.` })),
      ...(parts.includes("speaks") && !jobs.includes("speaks") ? languagesBack(k, after) : []),
      ...facts,
      ...(models.memory !== null && next.models.memory === null && talkingRef(after.view) !== null ? [{ title: "Memory", text: "Its setting goes back to Same as talking." }] : []),
      ...gone.map((m) => ({ title: "My models", text: `${nameIn(view, m.ref)} leaves My models.` })),
      ...(stays.length === 0 ? [] : [{ title: "What stays", text: stays.map((p) => `${TITLES[p]}: ${doerOf(after, p) ?? "nothing"}.`).join(" ") }]),
    ],
    notes: [
      isWhole ? "" : stays.length === 0 ? "Put back keeps what was changed since." : `Put back leaves ${titles(stays)} as now.`,
      dropped === undefined ? "" : `Put back drops your ${dropped}.`,
      ...downloads,
    ].filter((t) => t !== ""),
  };
}
