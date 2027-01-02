import { isKeptLocal, recommendedVoice, voiceMode, type VoiceServiceView } from "@agentic/contracts";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { rankFor } from "../onboarding/model-rank.js";
import type { DropdownOption } from "../ui/index.js";
import { downloadsFor, movesOf, type JobPress } from "./job-switch.js";
import { BRAIN_VAR, pausedText } from "./my-models.js";
import { DOES, doerOf, followsThinking, isForced, labelOf, MEMORY_VAR, PARTS, rememberingNow, serviceNow, speechGoesTo, thinkingNow, type Fact, type Known, type Offer, type Part, type VoicePart } from "./one-key.js";
import { offerOf, partsOnPlan } from "./service-offer.js";
import type { EngineSettings, VoiceLanguage } from "./types.js";
import { listed, speaksWith, tableLanguages } from "./voice/choices.js";
import { canSpeak, isUnlisted, ownRowLanguages, unlistedNote } from "./voice/cloud-choice.js";
import { loadNote, loadOf } from "./voice/load.js";

export const HERE = "here ";
export const BY_SERVICE = "service";

export interface JobRow {
  id: string;
  title: string;
  short: string;
  facts: Fact[];
  isUsed: boolean;
  isOn?: boolean;
  isStuck?: true;
  isToChoose?: true;
  aside?: string;
  note?: string;
  pick?: { value: string; options: DropdownOption[] };
}

type Simulate = (press: JobPress) => EngineSettings | undefined;

export const TITLES: Readonly<Record<Part, string>> = { thinks: "Thinks", listens: "Listens", speaks: "Speaks", remembers: "Remembers" };
export const SENDS: Readonly<Record<Part, string>> = { thinks: "Sends messages, rules and memory", listens: "Sends your voice", speaks: "Sends Engine's answers", remembers: "Sends talks and facts" };
const SENDS_SHORT: Readonly<Record<Part, string>> = { ...SENDS, listens: "Sends voice", speaks: "Sends answers" };
const LACKS: Readonly<Record<VoicePart, string>> = { listens: "can't listen", speaks: "can't speak" };
const FORCED: Partial<Record<Part, string>> = {
  thinks: `${BRAIN_VAR} is set on this Mac, so it decides which model answers.`,
  remembers: `${MEMORY_VAR} is set on this Mac, so it decides which model remembers.`,
};
export const MOST_WORDS = 6;

export const isVoicePart = (part: Part): part is VoicePart => part === "listens" || part === "speaks";
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
export const bare = (doer: string | undefined): string | undefined => doer?.replace(/ on this Mac$/, "");
const isForcedPart = (k: Known, part: Part): boolean => (part === "thinks" && isForced(k.view, BRAIN_VAR)) || (part === "remembers" && isForced(k.view, MEMORY_VAR));

export function lackingIn({ view }: Known, { service }: Offer): VoiceLanguage[] {
  const { voice } = view.settings;
  return tableLanguages(voice).filter((l) => isUnlisted(service, l) && !isKeptLocal(voice, l));
}

function unlistedIn(k: Known, offer: Offer): string {
  const lacking = lackingIn(k, offer);
  if (lacking.length === 0) return "";
  const named = `${lacking.map((l) => LANGUAGE_PACKS[l].english).join(" and ")} not listed`;
  return [`${SENDS_SHORT.speaks}. ${named}`, `${SENDS_SHORT.speaks}. ${lacking.length} languages not listed`].find((t) => t.split(" ").length <= MOST_WORDS) ?? named;
}

export function downloadText(part: Part, { size, isGoing }: ReturnType<typeof downloadsFor>, doer: string, canDownload: boolean): string | undefined {
  const until = part === "listens" ? "Engine will not hear you until then" : "the macOS voice speaks until then";
  if (isGoing) return `${doer} is still downloading, and ${until}.`;
  if (size === undefined) return undefined;
  return canDownload ? `Engine will download ${size}, and ${until}.` : `${size} is not on this Mac. Until you download it, ${until.replace(/ until then$/, "")}.`;
}

export const memoryToo = (label: string): string => `Thinks turns Remembers on too, so talks and facts go to ${label}.`;
const memoryLeaves = (doer: string): string => `If off, ${doer} remembers too, so talks and facts go to it.`;

function ifOff(part: Part, doer: string): string {
  const text = `If off, ${doer} ${doer.includes(" and ") ? part.slice(0, -1) : part}`;
  return text.split(" ").length <= MOST_WORDS ? text : `If off, ${doer}`;
}

function switchRow(k: Known, offer: Offer, part: Part, simulate: Simulate): JobRow {
  const isOn = offer.uses.has(part);
  const row = { id: part, title: TITLES[part], isOn, isUsed: isOn };
  const now = doerOf(k, part);
  const next = simulate({ part, on: !isOn });
  if (next === undefined) return { ...row, short: SENDS[part], isStuck: true, aside: part === "thinks" && isOn ? "If off, choose another model" : now ?? "", facts: [{ title: "Turning it off", text: "No other model is left to answer you, so this opens Thinks, where you choose one." }] };
  const after = { ...k, view: { ...k.view, settings: next } };
  const then = doerOf(after, part);
  const { facts, dropped } = movesOf(k, next);
  const load = downloadsFor(k, k.view.settings.voice, next.voice, part);
  const { label, keyProvider = "" } = offer.service;
  const isMemoryToo = part === "thinks" && !isOn && !offer.uses.has("remembers") && offerOf(after, keyProvider)?.uses.has("remembers") === true;
  const isMemoryLeaving = part === "thinks" && isOn && next.models.memory === null && doerOf(k, "remembers") !== doerOf(after, "remembers");
  const notes = [
    dropped === undefined ? "" : `${TITLES[part]} drops your ${dropped}.`,
    isMemoryToo ? memoryToo(label) : "",
    isMemoryLeaving ? memoryLeaves(bare(then) ?? "nothing") : "",
    !isOn && partsOnPlan(k.view, keyProvider).includes(part) ? `${TITLES[part]} moves from your plan to your key.` : "",
  ].filter((t) => t !== "");
  const what = `${capital(then ?? "nothing")}${now === undefined ? "" : ` instead of ${now}`}.`;
  const download = downloadText(part, load, bare(then) ?? "", k.models?.canDownload === true);
  const size = load.size === undefined ? (load.isGoing ? `${isOn ? "if off, " : ""}still downloading` : undefined) : isOn ? `off downloads ${load.size}` : `${load.size} to download`;
  const short = size !== undefined ? `${SENDS_SHORT[part]}. ${capital(size)}` : part === "speaks" && !isOn ? unlistedIn(k, offer) || SENDS[part] : SENDS[part];
  return {
    ...row, short, facts: [{ title: isOn ? "Turning it off" : "Turning it on", text: [what, download].filter((t) => t !== undefined).join(" ") }, ...facts],
    aside: isOn ? ifOff(part, bare(then) ?? "nothing") : bare(now) ?? "",
    ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
  };
}

function isVoiceKnown({ services }: Known, { service }: Offer, simulate: Simulate): boolean {
  const on = simulate({ part: "speaks", on: true });
  return on !== undefined && serviceNow(on.voice, services, "speaks")?.id === service.id;
}

function rowFor(k: Known, offer: Offer, part: Part, simulate: Simulate): JobRow {
  const { view } = k;
  const now = doerOf(k, part);
  const isUsed = offer.uses.has(part);
  const plain = { id: part, title: TITLES[part], isUsed, ...(isUsed || now === undefined ? {} : { aside: bare(now) ?? "" }) };
  if (isForcedPart(k, part)) return { ...plain, short: "An environment variable decides this", facts: [{ title: "Why", text: FORCED[part] ?? "" }] };
  if (part === "speaks" && !isUsed && canSpeak(view.settings.voice, offer.service) && !isVoiceKnown(k, offer, simulate)) {
    return { ...plain, isToChoose: true, short: SENDS.speaks, facts: [{ title: "Turning it on", text: `${offer.service.label} has many voices. Choose one on the page Speaks, and it speaks.` }] };
  }
  if (isVoicePart(part) && !isUsed && !(part === "speaks" ? canSpeak : DOES.listens)(view.settings.voice, offer.service)) {
    return { ...plain, short: capital(LACKS[part]), facts: [{ title: "Why", text: `${offer.service.label} ${LACKS[part]}. ${now ?? ""} keeps doing this.` }] };
  }
  if (!isUsed && !isVoicePart(part) && offer.model?.paused === true) return { ...plain, short: "Paused", facts: [{ title: "Why", text: pausedText(offer.model.name) }] };
  if (part === "remembers" && isUsed && simulate({ part, on: false }) === undefined) return { ...plain, short: "Follows the model that thinks", facts: [{ title: "Now", text: `${now ?? ""}. Choose another model in Memory.` }] };
  return switchRow(k, offer, part, simulate);
}

const isOnMac = ({ models }: Known, id: string): boolean => ["here", "builtin"].includes(loadOf(models, { ids: [id] }).at);

function noteOf({ models }: Known, id: string): string {
  const load = loadOf(models, { ids: [id] });
  return loadNote(load) || "On this Mac";
}

function languageRow(k: Known, l: VoiceLanguage, speaker: VoiceServiceView): JobRow {
  const { view } = k;
  const { voice } = view.settings;
  const model = isKeptLocal(voice, l) ? speaksWith(voice, l) : undefined;
  const locals = rankFor(view.catalog.voiceModels, l, tableLanguages(voice)).filter((m) => isOnMac(k, m.id) || m.id === model || m.id === recommendedVoice(l));
  const by = voice.cloud?.speak?.name ?? speaker.starter?.name ?? "";
  const own = { value: BY_SERVICE, label: `${speaker.label}'s voice ${by}`.trim(), note: speechGoesTo(speaker.label) };
  const note = isUnlisted(speaker, l) ? `${unlistedNote(speaker.label)}. ` : "";
  return {
    id: l, title: `Speaks ${LANGUAGE_PACKS[l].english}`, isUsed: false,
    short: `${note === "" ? "" : "Not listed. "}${model === undefined ? "Its voice speaks it" : "This speaks it"}`,
    facts: [{ title: "Now", text: `${note}${model === undefined ? `Its voice speaks it${note === "" ? "" : " anyway"}` : `${labelOf(view, model)} speaks it`}.` }, { title: "Manual", text: "In Voice, Manual will use the voice you pick here too." }],
    pick: { value: model === undefined ? BY_SERVICE : HERE + model, options: [own, ...locals.map((m) => ({ value: HERE + m.id, label: labelOf(view, m.id), note: noteOf(k, m.id) }))] },
  };
}

export function jobRows(k: Known, offer: Offer, parts: readonly Part[], simulate: Simulate): JobRow[] {
  const { voice } = k.view.settings;
  const speaker = offer.uses.has("speaks") ? serviceNow(voice, k.services, "speaks") : undefined;
  return [
    ...PARTS.filter((part) => parts.includes(part)).map((part) => rowFor(k, offer, part, simulate)),
    ...(speaker === undefined ? [] : ownRowLanguages(voice, speaker).map((l) => languageRow(k, l, speaker))),
  ];
}

export function easyNote(k: Known, rows: readonly JobRow[]): string {
  const turning = rows.filter((r) => r.isOn === false && (r.id === "listens" || r.id === "speaks")).map((r) => r.title);
  return voiceMode(k.view.settings.voice) !== "easy" || turning.length === 0 ? "" : `${listed(turning)} ${turning.length === 1 ? "turns" : "turn"} Easy off`;
}

export function saidAfterSet(k: Known, { service, uses }: Offer, parts: readonly Part[]): string {
  const given = PARTS.filter((p) => parts.includes(p) || (p === "remembers" && parts.includes("thinks") && uses.has(p)));
  const waits = k.view.settings.voice.enabled ? [] : given.filter(isVoicePart);
  const now = given.filter((p) => !waits.some((w) => w === p));
  return [
    ...(now.length === 0 ? [] : [`${service.label} ${listed(now)} now.`]),
    ...(waits.length === 0 ? [] : [`${now.length === 0 ? service.label : "It"} ${listed(waits)} when Voice is on.`]),
  ].join(" ");
}

export function saidAfter(k: Known, offer: Offer, part: Part, on: boolean): string {
  const { label } = offer.service;
  const isLater = isVoicePart(part) && !k.view.settings.voice.enabled;
  const when = isLater ? "when Voice is on" : "now";
  const isMemoryToo = part === "thinks" && offer.uses.has("remembers");
  if (on) return `${label} ${part}${isMemoryToo && followsThinking(k.view, offer) ? " and remembers" : ""} ${when}.`;
  const isFollowed = part === "thinks" && k.view.settings.models.memory === null && thinkingNow(k.view) !== null && rememberingNow(k.view) === thinkingNow(k.view);
  return `${bare(doerOf(k, part)) ?? "Nothing"} ${part}${isFollowed ? " and remembers" : ""} ${when}.${isMemoryToo ? ` ${label} still remembers.` : ""}`;
}
