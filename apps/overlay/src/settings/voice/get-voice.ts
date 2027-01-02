import { isRetired } from "@agentic/contracts";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import type { VoiceModel } from "../types.js";
import { chip, segments, textField, tooltip } from "../../ui/index.js";
import { formatSize, LANGUAGE_PACKS } from "../../onboarding/language.js";
import { block, h, setting } from "../dom.js";
import { hasWords } from "../model-list.js";
import { listed, tableLanguages } from "./choices.js";
import { modelsProblem } from "./disk.js";
import type { Screen } from "./live.js";
import { loadControl, MAC_ONLY, refusalOf } from "./load-control.js";
import { languageName, languagesLine, shortLanguages } from "./models-text.js";

const FIND: Readonly<Record<VoiceModel["stage"], string>> = { stt: "Search models or languages", tts: "Search voices or languages" };

const wordsOf = (m: VoiceModel): string => [m.label, ...m.languages.map((l) => `${LANGUAGE_PACKS[l].english} ${LANGUAGE_PACKS[l].name}`)].join(" ");

function modelRow(s: Screen, m: VoiceModel): HTMLElement {
  const mine = tableLanguages(s.voice);
  const label = h("span", { className: "field-label", text: m.label });
  const known = m.languages.length === VOICE_LANGUAGES.length ? [] : m.languages.map(languageName);
  const name = known.length <= 1 ? label : tooltip(label, { about: m.label, points: [{ title: languagesLine(m.languages, mine), text: `Knows ${listed(known)}.` }] });
  return h("li", { className: "v-model", attrs: { "data-model": m.id, "data-item": `voice ${m.id}`, "data-tip-row": "" } }, [
    h("div", { className: "v-row-text" }, [name, h("span", { className: "hint", text: shortLanguages(m.languages, mine) })]),
    h("div", { className: "v-model-end" }, [h("span", { className: "v-state", text: formatSize(m.sizeMb) }), loadControl(s, { key: `model ${m.id}`, look: "row", what: m.label, ids: [m.id] })]),
    refusalOf(s, m.id),
  ]);
}

function creditLines(m: VoiceModel): string[] {
  const voices = m.voices ?? [];
  const credited = new Map<string, string[]>();
  for (const v of voices) {
    if (v.credit === undefined) continue;
    const words = `${v.credit.replace(/\.$/, "")} (${v.license})`;
    credited.set(words, [...(credited.get(words) ?? []), v.label]);
  }
  const lines = [...credited].map(([words, labels]) => `${labels.length === voices.length ? m.label : labels.join("; ")}: ${words}`);
  if (lines.some((l) => l.startsWith(`${m.label}: `))) return lines;
  return [`${m.label}: ${m.credit === undefined ? `licence ${m.license}` : `${m.credit} (${m.license})`}`, ...lines];
}

export function getVoice(s: Screen): (Node | null)[] {
  const { library: stage, find, mine } = s.ui;
  const languages = tableLanguages(s.voice);
  const all = s.view.catalog.voiceModels.filter((m) => m.stage === stage && m.sizeMb > 0);
  const fits = all.filter((m) => !isRetired(m.id)).filter((m) => hasWords(wordsOf(m), find.trim()) && (!mine || languages.every((l) => m.languages.includes(l))));
  const tabs = segments("Which models", [{ value: "stt", label: "Listening" }, { value: "tts", label: "Speaking" }] as const, (v) => s.set({ library: v }), "voice-library");
  tabs.show(stage);
  const search = textField({ value: find, type: "search", name: "voice-search", placeholder: FIND[stage], label: FIND[stage], attrs: { autocomplete: "off", spellcheck: "false" }, onInput: (v) => s.set({ find: v }) });
  search.classList.add("v-search");
  const known = chip(`Knows ${listed(languages.map(languageName))}`, { pressed: mine, attrs: { name: "voice-mine" }, onChange: (on) => s.set({ mine: on }) });
  const macOnly = s.island(
    () => String(s.models.view()?.canDownload),
    () => {
      const p = h("p", { className: "hint", text: MAC_ONLY });
      p.hidden = s.models.view()?.canDownload !== false;
      return p;
    },
  );
  return [
    setting("voice-downloads", h("div", { className: "v-library" }, [
      tabs.el, search, known, macOnly, modelsProblem(s, () => fits.map((m) => m.id)),
      fits.length === 0
        ? h("p", { className: "hint", attrs: { "data-note": "none", role: "status" }, text: "No model fits. Try another word." })
        : h("ul", { className: "v-models" }, fits.map((m) => modelRow(s, m))),
    ])),
    block("Licences and credits", [h("ul", { className: "v-credits" }, all.flatMap(creditLines).map((text) => h("li", { text })))]),
  ];
}
