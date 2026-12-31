import { VOICE_LANGUAGES } from "@agentic/contracts";
import type { VoiceModel } from "../types.js";
import { badge, segments } from "../../ui/index.js";
import { formatSize } from "../../onboarding/language.js";
import { block, h, setting } from "../dom.js";
import { languagesOf } from "./choices.js";
import { modelsProblem } from "./disk.js";
import type { Screen } from "./live.js";
import { isReady } from "./load.js";
import { loadControl, loadFor, MAC_ONLY, refusalOf } from "./load-control.js";
import { languagesText } from "./models-text.js";

const SUBS: Readonly<Record<VoiceModel["stage"], string>> = {
  stt: "These hear you. You choose one under Listens with.",
  tts: "These speak to you. You choose one under Speaks with.",
};

interface Use {
  text: string;
  chosen: boolean;
}

const standsIn = (m: VoiceModel): boolean => m.stage === "tts" && m.isDefault && m.languages.length === VOICE_LANGUAGES.length;

function useOf(s: Screen, m: VoiceModel): Use | undefined {
  if (s.models.view()?.inUse.includes(m.id) !== true) return undefined;
  const languages = languagesOf(s.voice, m);
  if (languages.length === 0 && standsIn(m)) return { text: "Stands in", chosen: false };
  if (!isReady(loadFor(s, { ids: [m.id] }))) return { text: "Chosen, not downloaded", chosen: false };
  return { text: languages.length === 0 ? "In use" : `In use: ${languagesText(languages)}`, chosen: true };
}

function modelRow(s: Screen, m: VoiceModel): HTMLElement {
  const used = s.island(() => JSON.stringify(useOf(s, m)) ?? "", () => {
    const use = useOf(s, m);
    const word = badge(use?.text ?? "", use?.chosen === true ? { tone: "accent", lead: "check" } : {});
    word.hidden = use === undefined;
    return word;
  });
  const text = [languagesText(m.languages), `Licence ${m.license}`, ...(m.note === undefined ? [] : [m.note])].map((t) => t.replace(/\.$/, "")).join(". ");
  return h("li", { className: "v-model", attrs: { "data-model": m.id } }, [
    h("div", { className: "v-row-text" }, [h("div", { className: "v-model-title" }, [h("span", { className: "field-label", text: m.label }), used]), h("span", { className: "hint", text: `${text}.` })]),
    h("div", { className: "v-model-end" }, [m.sizeMb > 0 ? h("span", { className: "v-state", text: formatSize(m.sizeMb) }) : null, loadControl(s, { key: `model ${m.id}`, look: "row", what: m.label, ids: [m.id] })]),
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
  const own = m.credit === undefined ? [] : [`${m.label}: ${m.credit} (${m.license})`];
  return [...own, ...[...credited].map(([words, labels]) => `${labels.length === voices.length ? m.label : labels.join("; ")}: ${words}`)];
}

function credits(s: Screen, stage: VoiceModel["stage"]): HTMLElement | null {
  const lines = s.view.catalog.voiceModels.filter((m) => m.stage === stage).flatMap(creditLines);
  return lines.length === 0 ? null : block(stage === "tts" ? "Voice credits" : "Model credits", [h("ul", { className: "v-credits" }, lines.map((text) => h("li", { text })))]);
}

export function library(s: Screen): (Node | null)[] {
  const stage = s.ui.library;
  const tabs = segments("Which models", [{ value: "stt", label: "Listening" }, { value: "tts", label: "Speaking" }] as const, (v) => s.set({ library: v }), "voice-library");
  tabs.show(stage);
  const macOnly = s.island(
    () => String(s.models.view()?.canDownload),
    () => {
      const p = h("p", { className: "hint", text: MAC_ONLY });
      p.hidden = s.models.view()?.canDownload !== false;
      return p;
    },
  );
  return [
    h("p", { className: "v-library-sub", text: SUBS[stage] }),
    setting("voice-downloads", h("div", { className: "v-library" }, [
      tabs.el,
      macOnly,
      modelsProblem(s, () => s.view.catalog.voiceModels.filter((m) => m.stage === stage).map((m) => m.id)),
      h("ul", { className: "v-models" }, s.view.catalog.voiceModels.filter((m) => m.stage === stage).map((m) => modelRow(s, m))),
    ])),
    credits(s, stage),
  ];
}
