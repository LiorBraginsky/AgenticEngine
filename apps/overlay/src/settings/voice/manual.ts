import { betterListening, offered, rankFor, unheard } from "../../onboarding/model-rank.js";
import { hearsFirst, listensWith, modelKnows } from "@agentic/contracts";
import { formatSize } from "../../onboarding/language.js";
import { button, icon } from "../../ui/ds.js";
import { block, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { VoiceLanguage, VoiceModel } from "../types.js";
import { addLanguageRow } from "./add-language.js";
import { listed, pickListening, removeLanguage, speaksWith, tableLanguages, type VoiceSettings } from "./choices.js";
import type { Screen } from "./live.js";
import { loadNote, type LoadQuery } from "./load.js";
import { loadControl, loadFor } from "./load-control.js";
import { menuItem, popover, tile } from "./menu.js";
import { languageName, modelOf } from "./models-text.js";
import { speakerPicker } from "./speaker.js";
import { helperIds } from "./stage.js";

export const DOWNLOADS_NOTE = "A model you pick here downloads right away.";

type Side = "listen" | "speak";
const SIDE_NAMES: Readonly<Record<Side, "listens-with" | "speaks-with">> = { listen: "listens-with", speak: "speaks-with" };

export function pin(voice: VoiceSettings): void {
  voice.mode ??= "manual";
}

function optionsFor(s: Screen, side: Side, row: VoiceLanguage, current: string): VoiceModel[] {
  const models = s.view.catalog.voiceModels;
  if (side === "speak") return rankFor(models, row, tableLanguages(s.voice));
  return offered(rankFor(models, "stt", [row]).filter((m) => m.id === current || m.languages.includes(row)), [row], current);
}

function modelTile(s: Screen, side: Side, row: VoiceLanguage): HTMLElement {
  const key = `${side} ${row}`;
  const current = side === "listen" ? listensWith(s.voice, row) : speaksWith(s.voice, row);
  const model = modelOf(s, current);
  const label = `${languageName(row)}, ${nameOf(SIDE_NAMES[side]).toLowerCase()}`;
  const query: LoadQuery = { ids: [current], ...(side === "listen" && row === "en" ? { helpers: helperIds(s) } : {}) };
  const options = optionsFor(s, side, row, current);
  const choose = (id: string): void => {
    s.edit((voice) => {
      pin(voice);
      if (side === "listen") pickListening(voice, [row], id);
      else voice.tts.languages[row] = id;
    }, `menu ${key}`);
    s.fetch([id]);
  };
  const note = (m: VoiceModel): HTMLElement => {
    const read = (): string => loadNote(loadFor(s, { ids: [m.id] })) || (m.sizeMb > 0 ? formatSize(m.sizeMb) : "Built into macOS");
    return s.island(read, () => h("span", { className: "v-item-note", text: read() }));
  };
  return tile(s, {
    key,
    label,
    title: model?.label ?? current,
    lead: side === "listen" ? "mic" : "wave",
    state: [loadControl(s, { key, look: "tile", what: model?.label ?? current, ...query }), model === undefined || side === "listen" ? null : speakerPicker(s, model, row, row)],
    menu: () => popover(s, key, label, [
      h("div", { className: "v-scroll", attrs: { "data-scroll": "" } }, options.map((m, i) => menuItem({
        id: m.id,
        title: m.label,
        note: note(m),
        lead: side === "listen" ? "mic" : "wave",
        on: m.id === current,
        ...(m.id === current ? { mark: "In use" } : i === 0 ? { mark: "Recommended" } : {}),
        pick: () => choose(m.id),
      }))),
      h("div", { className: "v-pop-foot" }, [menuItem({ id: "all-models", title: "All voice models…", pick: () => { s.set({ open: null }); s.openLibrary(); } })]),
    ]),
  });
}

function tableRow(s: Screen, row: VoiceLanguage): HTMLElement {
  const name = languageName(row);
  let remove: HTMLElement | null = null;
  if (row !== "en") {
    const b = h("button", { className: "v-remove", attrs: { type: "button", "data-remove-voice": row, "aria-label": `Remove ${name}` } }, [icon("x", 14)]);
    b.addEventListener("click", () => s.edit((voice) => { pin(voice); removeLanguage(voice, row); }, "add-language"));
    remove = b;
  }
  return h("div", { className: "v-table-row", attrs: { role: "row", "data-language": row } }, [
    h("div", { className: "v-cell-name", attrs: { role: "rowheader" } }, [
      h("span", { className: "field-label", text: name }),
    ]),
    ...(["listen", "speak"] as const).map((side) =>
      setting(SIDE_NAMES[side], h("div", { className: "v-cell", attrs: { role: "cell" } }, [h("span", { className: "v-cap hint", text: nameOf(SIDE_NAMES[side]) }), modelTile(s, side, row)]))),
    h("div", { className: "v-cell-end", attrs: { role: "cell" } }, [remove]),
  ]);
}

function hearingNotes(s: Screen, languages: readonly VoiceLanguage[]): (HTMLElement | null)[] {
  const first = hearsFirst(s.voice);
  const ears = modelOf(s, first);
  const deaf = ears === undefined ? [] : unheard(ears, languages);
  const others = languages.filter((l) => listensWith(s.voice, l) !== first);
  const twice = others.filter((l) => modelKnows(listensWith(s.voice, l), l));
  const unfit = others.filter((l) => !twice.includes(l) && !deaf.includes(l));
  const better = betterListening(s.view.catalog.voiceModels, languages, first);
  const names = listed(deaf.map(languageName));
  const them = deaf.length === 1 ? "it" : "them";
  const swap = better === undefined ? null : button(`Use ${better.label}`, {
    onClick: () => {
      s.edit((voice) => { pin(voice); pickListening(voice, languages.filter((l) => deaf.includes(l) || !others.includes(l)), better.id); }, "menu listen en");
      s.fetch([better.id]);
    },
  });
  return [
    deaf.length === 0 ? null : h("div", { className: "v-note", attrs: { "data-note": "unheard" } }, [
      h("p", { className: "hint", text: `${ears?.label ?? ""} hears you first and does not know ${names}, so Engine may not notice when you speak ${them}.` }),
      swap,
    ]),
    unfit.length === 0 ? null : h("p", {
      className: "hint", attrs: { "data-note": "unfit" },
      text: `The listening model of ${listed(unfit.map(languageName))} does not know ${unfit.length === 1 ? "that language" : "those languages"}, so ${ears?.label ?? "the first model"} hears ${unfit.length === 1 ? "it" : "them"} instead.`,
    }),
    twice.length === 0 ? null : h("p", {
      className: "hint", attrs: { "data-note": "heard-twice" },
      text: `${listed(twice.map(languageName))} ${twice.length === 1 ? "has" : "have"} a different listening model. Engine hears those phrases twice, so answers start a little later.`,
    }),
  ];
}

export function manual(s: Screen): HTMLElement {
  const languages = tableLanguages(s.voice);
  const head = h("div", { className: "v-table-row v-table-head", attrs: { role: "row" } }, [
    h("span", { className: "v-hidden", text: "Language", attrs: { role: "columnheader" } }),
    h("span", { className: "hint", text: nameOf("listens-with"), attrs: { role: "columnheader" } }),
    h("span", { className: "hint", text: nameOf("speaks-with"), attrs: { role: "columnheader" } }),
  ]);
  return block("Languages", [
    h("div", { className: "v-table", attrs: { role: "table", "aria-label": "Languages" } }, [head, ...languages.map((row) => tableRow(s, row))]),
    addLanguageRow(s, languages),
    h("p", { className: "hint", attrs: { "data-note": "other-languages" }, text: "If an answer is in another language, the voice you are talking with says it when it can. Otherwise the macOS voice does." }),
    ...hearingNotes(s, languages),
    h("p", { className: "hint", attrs: { "data-note": "downloads" }, text: DOWNLOADS_NOTE }),
  ]);
}
