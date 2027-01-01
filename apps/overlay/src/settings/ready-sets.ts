import { voiceMode } from "@agentic/contracts";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { bare, capital, downloadText, isVoicePart, lackingIn, memoryToo, MOST_WORDS, SENDS, TITLES } from "./job-rows.js";
import { downloadsFor, movesOf } from "./job-switch.js";
import { doerOf, PARTS, type Fact, type Known, type Offer, type Part } from "./one-key.js";
import { offerOf, partsOnPlan, VOICE_OFF } from "./service-offer.js";
import type { EngineSettings } from "./types.js";
import { listed } from "./voice/choices.js";

export interface ReadySet {
  id: "voice" | "all" | "think" | "none";
  title: string;
  short: string;
  first: string;
  facts: Fact[];
  gives: Part[];
  notes: string[];
}

type Simulate = (parts: readonly Part[]) => EngineSettings | undefined;

const SENT: Readonly<Record<Part, string>> = { thinks: "messages", listens: "voice", speaks: "answers", remembers: "memory" };

function sends(gives: readonly Part[], isMore: boolean): string {
  const voice = gives.some(isVoicePart);
  const text = PARTS.every((p) => gives.includes(p)) ? "Sends your talks, voice and memory" : !voice && gives.length > 1 ? "Sends messages, rules, talks and facts" : !voice && gives[0] !== undefined ? SENDS[gives[0]] : `Sends ${listed(gives.map((p) => SENT[p]))}`;
  return isMore && text.split(" ").length < MOST_WORDS ? `${text} too` : text;
}

function firstLine(k: Known, gives: readonly Part[], next: EngineSettings): string {
  if (!gives.some(isVoicePart)) return "";
  const load = downloadsFor(k, k.view.settings.voice, next.voice, gives.includes("listens") ? "listens" : "speaks");
  const download = load.isGoing ? "Still downloading" : load.size === undefined ? "" : `${load.size} to download`;
  if (next.voice.enabled) return download;
  return download === "" ? "Voice is off" : `${download}. Voice off`;
}

function unlistedNote(k: Known, offer: Offer): string {
  const names = lackingIn(k, offer).map((l) => LANGUAGE_PACKS[l].english);
  return names.length === 0 ? "" : `${offer.service.label} doesn't list ${listed(names)} for speaking.`;
}

function setOf(k: Known, provider: string, offer: Offer, has: ReadonlySet<Part>, { id, title, gives }: Pick<ReadySet, "id" | "title" | "gives">, next: EngineSettings): ReadySet {
  const after = { ...k, view: { ...k.view, settings: next } };
  const { facts, dropped } = movesOf(k, next);
  const { label } = offer.service;
  const stays = PARTS.filter((p) => p !== "remembers" && !gives.includes(p) && !has.has(p));
  const voice = gives.filter(isVoicePart);
  const downloads = voice.map((p) => downloadText(p, downloadsFor(k, k.view.settings.voice, next.voice, p), bare(doerOf(after, p)) ?? "", k.models?.canDownload === true) ?? "");
  const isMemoryToo = gives.includes("thinks") && !gives.includes("remembers") && !has.has("remembers") && offerOf(after, provider)?.uses.has("remembers") === true;
  return {
    id, title, gives, short: sends(gives, has.size > 0), first: firstLine(k, gives, next),
    facts: [
      ...gives.map((p) => {
        const now = doerOf(k, p);
        return { title: TITLES[p], text: `${capital(doerOf(after, p) ?? label)}${now === undefined ? "" : ` instead of ${now}`}.` };
      }),
      ...(stays.length === 0 ? [] : [{ title: "What stays", text: stays.map((p) => `${TITLES[p]}: ${doerOf(after, p) ?? "nothing"}.`).join(" ") }]),
      ...facts,
    ],
    notes: [
      dropped === undefined ? "" : `${title} drops your ${dropped}.`,
      isMemoryToo ? memoryToo(label) : "",
      gives.includes("speaks") ? unlistedNote(k, offer) : "",
      ...downloads,
    ].filter((t) => t !== ""),
  };
}

function nothing({ service }: Offer, has: readonly Part[]): ReadySet {
  const short = has.length > 0 ? `${capital(listed(has))}, as now` : service.custom === true && service.key === "missing" ? "Nothing is sent" : "The key stays in your Keychain";
  return { id: "none", title: "Nothing for now", short, first: "", gives: [], notes: [], facts: [{ title: "What happens", text: `Nothing changes. Here you will see each job of ${service.label} with its own switch.` }] };
}

export function readySets(k: Known, provider: string, offer: Offer, simulate: Simulate): ReadySet[] {
  const { service, model, uses, can } = offer;
  const has = new Set<Part>([...uses, ...partsOnPlan(k.view, provider)]);
  const able: Part[] = PARTS.filter((p) => (p === "listens" ? service.hears : p === "speaks" ? service.speaks : model !== undefined));
  const isThinker = able.includes("thinks");
  if (able.length < 2) return [];
  const wanted: { id: ReadySet["id"]; title: string; parts: Part[]; isTrue: boolean }[] = [
    { id: "voice", title: "Hear and speak", parts: ["listens", "speaks"], isTrue: service.hears && service.speaks },
    { id: "all", title: "Everything", parts: able, isTrue: isThinker },
    { id: "think", title: "Only think", parts: ["thinks"], isTrue: isThinker && has.size === 0 },
  ];
  const made = wanted.flatMap(({ id, title, parts, isTrue }) => {
    const gives = parts.filter((p) => !has.has(p));
    if (!isTrue || gives.length === 0 || !gives.every((p) => can.has(p))) return [];
    const next = simulate(gives);
    if (next === undefined) return [];
    const result = offerOf({ ...k, view: { ...k.view, settings: next } }, provider)?.uses;
    return [{ set: setOf(k, provider, offer, has, { id, title, gives }, next), does: PARTS.filter((p) => result?.has(p)).join() }];
  });
  const all = made.find((m) => m.set.id === "all");
  const sets = made.filter((m) => m === all || m.does !== all?.does).map((m) => m.set);
  return sets.length === 0 ? [] : [...sets, nothing(offer, PARTS.filter((p) => has.has(p)))];
}

export function notesBefore({ view }: Known, sets: readonly ReadySet[]): string[] {
  const { voice } = view.settings;
  const isVoice = sets.some((x) => x.gives.some(isVoicePart));
  return [...new Set([
    ...(isVoice && !voice.enabled ? [VOICE_OFF] : []),
    ...(isVoice && voiceMode(voice) === "easy" ? ["Listening or speaking turns Easy off"] : []),
    ...sets.flatMap((x) => x.notes),
  ])];
}
