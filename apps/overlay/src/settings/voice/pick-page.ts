import { VOICE_LIBRARIES, voiceMode, type VoiceServiceView } from "@agentic/contracts";
import { button, pressRow, pressWith, textField, tooltip, type TooltipPoint } from "../../ui/index.js";
import { dataLine } from "../data-line.js";
import { dataConditionOf } from "../data-notice.js";
import { block, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { formatSize } from "../../onboarding/language.js";
import { sizeOf } from "../mac-row.js";
import { hasChat, pageIdOf } from "../service-offer.js";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { isSpokenByService, listed, modelHere, neededModels, newlyNeeded, resumedBy, tableLanguages, withKnownServices, type VoiceSettings } from "./choices.js";
import { canHear, cloudOf, serviceLabel, textGoesTo, voiceGoesTo } from "./cloud-choice.js";
import { cloudLanguages } from "./cloud-languages.js";
import { modelsProblem } from "./disk.js";
import { GET_VOICE, type Screen, type ServiceName } from "./live.js";
import { cutShortIn, isReady } from "./load.js";
import { loadControl, loadFor, refusalOf } from "./load-control.js";
import { labelOf, languageName, languagesLine, modelOf, NOT_LISTED, shortLabel, shortLanguages } from "./models-text.js";
import { afterPress, hasKey, hearingService, isChosen, knownOf, movesOf, searchableServices, speakingService, speakingServices, usedFor, useModel, useService, type Move, type Press } from "./pick.js";
import { REASON_WORDS } from "./player.js";
import type { CloudVoiceRow } from "./services-store.js";
import { troubleOf } from "./service-trouble.js";
import { listenButton } from "./speaker.js";
import { speakerRows } from "./speaker-rows.js";
import { helperIds } from "./stage.js";

type Stage = VoiceModel["stage"];

interface Side {
  setting: "listen-choice" | "speak-choice";
  empty: string;
}

const SIDES: Readonly<Record<Stage, Side>> = {
  stt: { setting: "listen-choice", empty: "No listening model on this Mac yet." },
  tts: { setting: "speak-choice", empty: "No voice on this Mac yet." },
};

const working = (s: Screen): VoiceSettings => s.view.settings.voice;
const used = (text: string): HTMLElement => h("span", { className: "v-used", text });

function choiceRow(s: Screen, { key, title, sub, isUsed, canUse = true, press, end, note = null }: { key: string; title: string; sub: string; isUsed: boolean; canUse?: boolean; press(): void; end: Node | null; note?: HTMLElement | null }): HTMLElement {
  const row = pressRow({ title, sub, mark: true, look: "bare", attrs: { name: `use ${key}`, "data-item": key, "aria-pressed": String(isUsed), ...(canUse ? {} : { "aria-disabled": "true" }) } });
  if (canUse && !isUsed) row.addEventListener("click", press);
  return pressWith(row, [end, note], "v-pick");
}

function modelRow(s: Screen, m: VoiceModel): HTMLElement {
  const mine = tableLanguages(s.voice);
  const [uses, works] = [usedFor(s.voice, m), usedFor(working(s), m)];
  const state = s.models.view()?.states[m.id];
  const word = works.length === tableLanguages(working(s)).length || (m.stage === "stt" && works.length === knownOf(working(s), m).length) ? "In use" : `In use for ${listed(works.map(languageName))}`;
  return choiceRow(s, {
    key: `voice ${m.id}`, title: m.label, sub: shortLanguages(m.languages, mine), isUsed: isChosen(s.voice, m), canUse: knownOf(s.voice, m).length > 0,
    press: () => s.edit((voice) => useModel(voice, m), `use voice ${m.id}`),
    end: works.length > 0 ? used(word) : uses.length > 0 ? null : loadControl(s, { key: `pick ${m.id}`, look: "row", what: m.label, ids: [m.id], ...(state?.state === "installed" ? { here: sizeOf(state.bytes) } : {}) }),
    note: refusalOf(s, m.id),
  });
}

const isHere = (s: Screen, id: string): boolean => ["here", "builtin"].includes(loadFor(s, { ids: [id] }).at);
const modelsHere = (s: Screen, stage: Stage): VoiceModel[] => s.view.catalog.voiceModels.filter((m) => m.stage === stage && isHere(s, m.id));

function onThisMac(s: Screen, stage: Stage): HTMLElement {
  const empty = (): string => (s.models.view() !== null ? SIDES[stage].empty : s.models.note() === "" ? "Looking at what is on this Mac…" : "");
  return s.island(
    () => `${modelsHere(s, stage).map((m) => m.id).join()} ${empty()}`,
    () => {
      const here = modelsHere(s, stage);
      return h("div", { className: "v-picks" }, here.length > 0 ? here.map((m) => modelRow(s, m)) : empty() === "" ? [] : [h("p", { className: "hint", attrs: { "data-note": "none", role: "status" }, text: empty() })]);
    },
  );
}

function lost(s: Screen, stage: Stage): HTMLElement {
  const needed = neededModels(s.voice, voiceMode(s.voice))[stage === "stt" ? "hear" : "speak"];
  const text = (): string => needed.filter((id) => isGone(s, id)).map((id) => `${labelOf(s, id)} is chosen, but Engine no longer offers it. Pick another voice.`).join(" ");
  return s.island(text, () => {
    const p = h("p", { className: "hint", attrs: { "data-note": "lost", role: "status" }, text: text() });
    p.hidden = text() === "";
    return p;
  });
}

function missing(s: Screen, stage: Stage): HTMLElement {
  const needed = neededModels(s.voice, voiceMode(s.voice))[stage === "stt" ? "hear" : "speak"];
  const ids = (): string[] => needed.filter((id) => !["here", "builtin", "gone", "unknown"].includes(loadFor(s, { ids: [id] }).at));
  const helpers = stage === "stt" ? helperIds(s) : [];
  const isDeaf = (): boolean => !isReady(loadFor(s, { ids: [], helpers }));
  return s.island(
    () => `${ids().join()} ${isDeaf()}`,
    () => {
      const now = ids();
      const what = listed(now.map((id) => labelOf(s, id)));
      const row = h("div", { className: "v-note", attrs: { "data-note": "missing" } }, [
        h("p", { className: "hint", text: now.length === 0 ? "Engine needs one more download to hear when you talk." : `${what} ${now.length === 1 ? "is chosen, but it is" : "are chosen, but they are"} not on this Mac yet.` }),
        loadControl(s, { key: `missing ${stage}`, look: "row", what: what || "what Engine needs to hear when you talk", ids: now, helpers }),
      ]);
      row.hidden = now.length === 0 && !isDeaf();
      return row;
    },
  );
}

function aboutData(s: Screen, x: VoiceServiceView, more: readonly TooltipPoint[]): HTMLElement | null {
  if (x.custom === true) return null;
  const { keyProvider = "" } = x;
  return s.island(
    () => JSON.stringify(s.stateOf(keyProvider)),
    () => dataLine({
      id: x.id, label: x.label, terms: x.terms, condition: dataConditionOf(s.view, keyProvider), state: s.stateOf(keyProvider), more, api: s.api,
      onSent: hasChat(s.view, x) ? () => s.openSent(keyProvider) : undefined,
    }),
  );
}

const fixLink = (s: Screen, { id, label }: ServiceName, page: string): HTMLElement => button(`Open ${label}`, { onClick: () => s.openService({ id, label }), attrs: { name: `fix ${id}`, "data-item": page } });

function lostRow(s: Screen, id: string, key: string, title: string): HTMLElement {
  const problem = s.services.loaded() ? "Not in this Engine version" : "Services not read yet";
  return choiceRow(s, { key, title, sub: chosenBut(problem), isUsed: true, press: () => undefined, end: fixLink(s, { id, label: id }, pageIdOf(s.view, { id })) });
}

const isLost = (s: Screen, id: string | undefined): id is string => id !== undefined && !s.services.list().some((x) => x.id === id);

function toFix(s: Screen, x: VoiceServiceView): HTMLElement {
  return fixLink(s, x, pageIdOf(s.view, x));
}

const chosenBut = (problem: string): string => `Chosen. ${problem}`;

const inSight = (note: string): string => note.split(/(?<=\.)\s/)[0] ?? note;

const ownNote = (x: VoiceServiceView): HTMLElement | null =>
  x.starter !== undefined && x.custom !== true ? null : h("p", { className: "hint", attrs: { "data-note": `about ${x.id}` }, text: inSight(x.note ?? `${NOT_LISTED}.`) });

const hearingAble = (s: Screen): VoiceServiceView[] => s.services.list().filter((x) => hasKey(s.voice, x) && canHear(s.voice, x));

function hearingServices(s: Screen): HTMLElement[] {
  const [now, works] = [hearingService(s.voice), hearingService(working(s))];
  const ready = hearingAble(s);
  const able = s.services.list().filter((x) => x.id === now || ready.includes(x));
  if (able.length === 0 && now === undefined) return [];
  const brokenOf = (x: VoiceServiceView): string => (x.id === now ? troubleOf(s.voice, x) : "");
  return [block("Your services", [
    h("div", { className: "v-picks" }, [...(isLost(s, now) ? [lostRow(s, now, `service ${now}`, now)] : []), ...able.flatMap((x) => [choiceRow(s, {
      key: `service ${x.id}`, title: x.label, sub: brokenOf(x) !== "" ? chosenBut(brokenOf(x)) : voiceGoesTo(x.label).replace(/\.$/, ""), isUsed: x.id === now,
      press: () => {
        s.edit((voice) => useService(voice, x.id), `use service ${x.id}`);
        s.fetch(helperIds(s));
      },
      end: brokenOf(x) !== "" ? toFix(s, x) : x.id === works ? used("In use") : null,
    }), ownNote(x), aboutData(s, x, [{ title: "When it listens", text: `${voiceGoesTo(x.label)} ${x.starter === undefined && x.note !== undefined ? x.note : `${NOT_LISTED}.`}` }])])]),
  ])];
}

function voicesOf(s: Screen, x: VoiceServiceView): { rows: CloudVoiceRow[]; status: string; isProblem: boolean; more: "none" | "ready" | "loading" } {
  const own = x.custom === true ? cloudOf(s.voice).custom?.voice : undefined;
  const { starter } = x;
  if (!x.listsVoices) {
    const rows = own !== undefined ? [{ id: own, name: own, sample: false }] : starter !== undefined ? [{ id: starter.id, name: starter.name, sample: false }] : [];
    return { rows, status: rows.length === 0 ? `${x.label} does not list its voices.` : "", isProblem: false, more: "none" };
  }
  const { rows, loading, problem, next } = s.services.voices(x.id);
  const status = problem !== undefined && !loading ? REASON_WORDS[problem] : rows.length > 0 ? "" : loading ? "Loading voices…" : "No voices found.";
  return { rows, status, isProblem: problem !== undefined && !loading, more: next === undefined ? "none" : loading ? "loading" : "ready" };
}

function serviceVoices(s: Screen, x: VoiceServiceView): HTMLElement {
  const [now, works] = [speakingService(s.voice), speakingService(working(s))];
  const speaksAny = (voice: VoiceSettings): boolean => tableLanguages(voice).some((l) => isSpokenByService(voice, l));
  return s.island(
    () => JSON.stringify(voicesOf(s, x)),
    () => {
      const { rows, status, isProblem, more } = voicesOf(s, x);
      const next = button(more === "loading" ? "Loading…" : `More voices from ${x.label}`, { disabled: more === "loading", onClick: () => s.services.more(x.id), attrs: { name: `more ${x.id}` } });
      return h("div", { className: "v-picks" }, [
        ...rows.map((v) => {
          const isUsed = now?.service === x.id && now.voice === v.id;
          const key = `service ${x.id} ${v.id}`;
          return choiceRow(s, {
            key, title: v.name, sub: isUsed && !speaksAny(s.voice) ? "Chosen. This Mac speaks your languages" : (v.note ?? ""), isUsed,
            press: () => s.edit((voice) => useService(voice, x.id, { voice: v.id, name: v.name }), `use ${key}`),
            end: h("div", { className: "v-pick-end" }, [works?.service === x.id && works.voice === v.id && speaksAny(working(s)) ? used("In use") : null, v.sample ? listenButton(s, { service: x.id, voice: v.id }, v.name, "row") : null]),
          });
        }),
        status === "" ? null : h("p", { className: isProblem ? "error" : "hint", attrs: { role: "status", "data-note": `voices ${x.id}` }, text: status }),
        more === "none" ? null : next,
      ]);
    },
  );
}

function findVoice(s: Screen): HTMLElement | null {
  const lists = searchableServices(s.voice, s.services.list());
  if (lists.length === 0) return null;
  const field = textField({
    value: s.ui.findVoice, type: "search", name: "find-voice", label: "Find a voice", placeholder: "Find a voice", attrs: { autocomplete: "off", spellcheck: "false" },
    onInput: (q) => { s.services.search(lists, q, true); s.set({ findVoice: q }); },
  });
  field.classList.add("v-search");
  return field;
}

function voiceSound(s: Screen): HTMLElement | null {
  const rows = speakerRows(s, neededModels(s.voice, voiceMode(s.voice)).speak, "speaks", speakingService(s.voice) !== undefined);
  return rows.length === 0 ? null : block(nameOf("voice-sound"), rows);
}

function voiceServices(s: Screen): HTMLElement[] {
  const now = speakingService(s.voice);
  const able = speakingServices(s.voice, s.services.list());
  const lost = now !== undefined && isLost(s, now.service) ? [block(now.service, [h("div", { className: "v-picks" }, [lostRow(s, now.service, `service ${now.service} ${now.voice}`, now.name)])])] : [];
  return [...lost, ...s.services.list().filter((x) => x.id === now?.service || able.includes(x)).map((x) => {
    const problem = x.id === now?.service ? troubleOf(s.voice, x) : "";
    const mine = tableLanguages(s.voice);
    const unlisted = x.starter === undefined ? [] : mine.filter((l) => x.starter?.languages.includes(l) === false);
    const known = x.starter === undefined ? (x.note ?? `${NOT_LISTED}.`) : `${languagesLine(x.starter.languages, mine)}.`;
    const data = aboutData(s, x, [{ title: "When it speaks", text: `${textGoesTo(x.label)} ${known}` }]);
    if (now !== undefined && problem !== "") {
      const chosen = choiceRow(s, { key: `service ${x.id} ${now.voice}`, title: now.name, sub: chosenBut(problem), isUsed: true, press: () => undefined, end: toFix(s, x) });
      return block(x.label, [h("div", { className: "v-picks" }, [chosen]), ...cloudLanguages(s), data]);
    }
    const sends = unlisted.length === 0 ? "Sends Engine's answers" : unlisted.length === 1 ? `Sends Engine's answers. ${unlisted.map(languageName).join("")} not listed` : `Sends answers. ${unlisted.length} languages not listed`;
    return block(x.label, [h("p", { className: "hint", attrs: { "data-note": `sends ${x.id}` }, text: sends }), x.starter === undefined ? ownNote(x) : null, serviceVoices(s, x), ...(x.id === now?.service ? cloudLanguages(s) : []), data]);
  })];
}

const JOBS: Readonly<Record<Stage, { name: string; other: Stage; it: string }>> = { stt: { name: "Listens", other: "tts", it: "model" }, tts: { name: "Speaks", other: "stt", it: "voice" } };

const NEW_VOICE = { voice: "", name: "" };

function pressesOf(s: Screen, stage: Stage): { models: Press[]; services: Press[] } {
  const able = stage === "tts" ? speakingServices(s.voice, s.services.list()) : hearingAble(s);
  return {
    models: modelsHere(s, stage).filter((m) => knownOf(s.voice, m).length > 0 && !isChosen(s.voice, m)).map((m) => ({ model: m, apply: (voice) => useModel(voice, m) })),
    services: able.map((x) => ({ apply: (voice) => useService(voice, x.id, stage === "tts" ? NEW_VOICE : undefined) })),
  };
}

type Group = Omit<Move, "language"> & { languages: VoiceLanguage[] };

function grouped(moves: readonly Move[]): Group[] {
  const groups = new Map<string, Group>();
  for (const { language, ...rest } of moves) {
    const key = JSON.stringify(rest);
    groups.set(key, { ...rest, languages: [...(groups.get(key)?.languages ?? []), language] });
  }
  return [...groups.values()];
}

const engineRuns = (s: Screen, voice: VoiceSettings): VoiceSettings => (s.services.loaded() ? withKnownServices(voice, s.services.list()) : voice);

function startedBy(s: Screen, after: VoiceSettings): { chosen: string[]; resumed: string[] } {
  const view = s.models.view();
  if (view?.canDownload !== true) return { chosen: [], resumed: [] };
  return { chosen: newlyNeeded(engineRuns(s, working(s)), engineRuns(s, after)).filter((id) => !isGone(s, id)), resumed: resumedBy(engineRuns(s, after), cutShortIn(view.states)) };
}

const isGoing = (s: Screen, id: string): boolean => loadFor(s, { ids: [id] }).at === "going";
const isGone = (s: Screen, id: string): boolean => loadFor(s, { ids: [id] }).at === "gone";
const isMissing = (s: Screen, id: string): boolean => isGone(s, id) || !isReady(loadFor(s, { ids: [id] }));
const downloadSize = (s: Screen, id: string): string => formatSize(modelOf(s, id)?.sizeMb ?? 0);

function ending(s: Screen, g: Group): string {
  const again = g.isOlder ? " again" : "";
  if (!isMissing(s, g.model)) return `${again}.`;
  if (isGone(s, g.model)) return `${again}, but it is no longer offered. Pick another voice.`;
  if (isGoing(s, g.model)) return `${again} once it has downloaded.`;
  return g.isFetched ? `${again} once Engine has downloaded it, ${downloadSize(s, g.model)}.` : `${again} once you download it.`;
}

function then(s: Screen, stage: Stage, g: Group, whom: string): string {
  const model = shortLabel(s, g.model);
  if (stage === "tts") return `${model} will speak ${whom}${ending(s, g)}`;
  if (!isMissing(s, g.model)) return g.isSame ? `${model} keeps hearing ${whom}.` : `${model} will hear ${whom}${ending(s, g)}`;
  if (isGoing(s, g.model)) return `Engine will not hear ${whom} until ${model} has downloaded.`;
  return g.isFetched ? `Engine will download ${model}, ${downloadSize(s, g.model)}, and will not hear ${whom} until then.` : `Engine will not hear ${whom} until you download ${model}.`;
}

const names = (g: Group, word?: "or"): string => listed(g.languages.map(languageName), word);

function elsewhere(s: Screen, stage: Stage, g: Group): string {
  if (stage === "tts") return `${names(g)} will speak with ${shortLabel(s, g.model)}${ending(s, g)}`;
  return then(s, stage, g, g.languages.length === tableLanguages(s.voice).length ? "you" : names(g));
}

const ifUnknown = (s: Screen, stage: Stage, g: Group): string =>
  `If the ${JOBS[stage].it} you choose does not know ${names(g, "or")}, ${then(s, stage, g, g.languages.length === 1 ? "it" : "them")}`;

const withService = (s: Screen, g: Group): string =>
  `With a service, ${g.isSame ? `${names(g)} ${g.languages.length === 1 ? "stays" : "stay"} with ${shortLabel(s, g.model)} on this Mac.` : then(s, "tts", g, names(g))}`;

function helpersToo(s: Screen, stage: Stage, { models, services }: ReturnType<typeof pressesOf>): string[] {
  const starts = [...models, ...services].map((p) => startedBy(s, afterPress(s.voice, p)));
  const isAsked = s.models.view()?.canDownload === true && stage === "stt" && services.length > 0;
  const isAll = isAsked || starts.some((x) => x.chosen.length > 0);
  if (!isAll && !starts.some((x) => x.resumed.length > 0)) return [];
  const load = loadFor(s, { ids: [], helpers: helperIds(s).filter((id) => isAll || id === VOICE_LIBRARIES.id) });
  if (load.at !== "missing" && load.at !== "failed") return [];
  return [`Choosing here can also download what Engine needs for voice to work, ${formatSize(load.mb)}.`];
}

interface Told extends TooltipPoint {
  inSight: boolean;
}

function moves(s: Screen, stage: Stage): Told[] {
  const mode = voiceMode(s.voice);
  const { other, it } = JOBS[stage];
  const { models, services } = pressesOf(s, stage);
  const after = (job: Stage, presses: readonly Press[]): Move[] => movesOf(s.voice, job, presses, (voice) => Object.values(startedBy(s, voice)).flat());
  const waits = (groups: readonly Group[]): boolean => groups.some((g) => isMissing(s, g.model));
  const backAfter = (presses: readonly Press[]): { text: string; inSight: boolean } => {
    const groups = grouped(after(other, presses).filter((m) => !m.isSame));
    return { text: groups.map((g) => elsewhere(s, other, g)).join(" "), inSight: waits(groups) };
  };
  const [byModel, byService] = [backAfter(models), backAfter(services)];
  const isOneWay = models.length === 0 || services.length === 0 || byModel.text === byService.text;
  const unknown = after(stage, models).filter((m) => stage === "stt" || !m.isSame);
  const kept = after(stage, services).filter((m) => !m.isSame || speakingService(s.voice) === undefined);
  const toCloud = services.length > 0 && mode !== "cloud";
  const dropped = cloudOf(s.voice)[other === "stt" ? "hear" : "speak"];
  const stays = listed([...new Set(tableLanguages(s.voice).map((l) => modelHere(s.voice, other, l)))].map((id) => shortLabel(s, id)));
  const setup = (text: string): Told => ({ title: "Voice setup", text, inSight: false });
  const job = JOBS[other].name;
  return [
    ...(mode === "easy" ? [setup("Voice is on Easy, so Engine picks the models. Choose another one here and Voice moves to Manual.")] : []),
    ...grouped(unknown).map((g) => ({ title: names(g), text: ifUnknown(s, stage, g), inSight: waits([g]) })),
    ...(toCloud ? [setup("Choose a service and Voice moves to Cloud.")] : []),
    ...(isOneWay ? [{ title: job, ...(byModel.text === "" ? byService : byModel) }] : [
      { title: job, text: byModel.text && `After you choose a ${it} on this Mac: ${byModel.text}`, inSight: byModel.inSight },
      { title: job, text: byService.text && `After you choose a service: ${byService.text}`, inSight: byService.inSight },
    ]),
    ...(toCloud && byService.text === "" ? [{ title: job, text: `${job} stays with ${stays} on this Mac.`, inSight: false }] : []),
    ...(toCloud && dropped !== undefined ? [{ title: job, text: `Choosing a service drops your older choice for ${job}, ${"name" in dropped ? `${dropped.name} from ` : ""}${serviceLabel(s, dropped.service)}.`, inSight: true }] : []),
    ...grouped(kept).map((g) => ({ title: names(g), text: withService(s, g), inSight: waits([g]) })),
    ...helpersToo(s, stage, { models, services }).map((text) => ({ title: "Downloads", text, inSight: true })),
  ].filter((x) => x.text !== "");
}

const MOST_NAMED = 3;

function beforePress(s: Screen, stage: Stage): HTMLElement {
  const mine = tableLanguages(s.voice).map(languageName);
  return s.island(() => JSON.stringify(moves(s, stage)), () => {
    const told = moves(s, stage);
    const isEasy = voiceMode(s.voice) === "easy";
    const points = [...(mine.length > MOST_NAMED ? [{ title: "You speak", text: `${listed(mine)}.` }] : []), ...(isEasy ? [] : told)];
    const lead = h("span", { className: "v-mine", text: `You speak ${mine.length > MOST_NAMED ? `${mine.length} languages` : listed(mine)}` });
    const easy = h("span", { text: "Choosing a model turns Easy off" });
    return h("div", { className: "v-before" }, [
      h("div", { className: "st-lead", attrs: { "data-tip-row": "", ...(isEasy ? {} : { "data-note": "moves" }) } }, [points.length === 0 ? lead : tooltip(lead, { about: "your languages and a choice here", points })]),
      isEasy ? h("div", { className: "hint", attrs: { "data-note": "moves", "data-tip-row": "" } }, [tooltip(easy, { about: "what a choice here changes", points: told })]) : null,
      ...told.filter((x) => x.inSight).map((x) => h("p", { className: "hint", attrs: { "data-note": "in-sight" }, text: x.text })),
    ]);
  });
}

function voiceOff(s: Screen): HTMLElement {
  const read = (): string => (!s.voice.enabled ? "Voice is off. What you choose here works once you turn it on." : s.models.view()?.speech === "failed" ? "Voice did not start, so nothing listens or speaks now." : "");
  return s.island(read, () => {
    const note = h("div", { className: "v-note", attrs: { "data-note": "voice-off" } }, [h("p", { className: "hint", text: read() }), button("Open Voice and language", { onClick: () => s.openVoice(), attrs: { name: "open-voice" } })]);
    note.hidden = read() === "";
    return note;
  });
}

export const getMore = (s: Screen, stage: Stage): HTMLElement => button(nameOf("voice-models"), { onClick: () => s.openLibrary(stage), attrs: { name: GET_VOICE, "data-item": GET_VOICE } });

export function pickPage(stage: Stage): (s: Screen) => (Node | null)[] {
  return (s) => {
    const services = stage === "stt" ? hearingServices(s) : voiceServices(s);
    return [
      beforePress(s, stage),
      setting(SIDES[stage].setting, h("div", { className: "v-page" }, [
        voiceOff(s),
        modelsProblem(s, () => modelsHere(s, stage).map((m) => m.id)),
        block("On this Mac", [onThisMac(s, stage), missing(s, stage), lost(s, stage), h("div", { className: "v-more" }, [getMore(s, stage)])]),
        ...(stage === "tts" ? [voiceSound(s), findVoice(s)] : []),
        ...services,
      ])),
    ];
  };
}
