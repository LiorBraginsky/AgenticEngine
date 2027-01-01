import { isKeptLocal } from "@agentic/contracts";
import { rankFor } from "../../onboarding/model-rank.js";
import type { PickRow } from "../../ui/index.js";
import { field, h, setting } from "../dom.js";
import type { VoiceLanguage } from "../types.js";
import { speakHere, speaksWith, tableLanguages } from "./choices.js";
import { cloudOf, isUnlisted, ownRowLanguages, textGoesTo, unlistedNote } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { loadControl, modelNote } from "./load-control.js";
import { inUse, tile } from "./menu.js";
import { labelOf, languageName } from "./models-text.js";

export function cloudLanguages(s: Screen, at: "speaks-with" | "speak-choice" = "speaks-with"): HTMLElement[] {
  const now = cloudOf(s.voice).speak;
  const service = s.services.list().find((x) => x.id === now?.service);
  if (now === undefined || service === undefined) return [];

  const unlisted = tableLanguages(s.voice).filter((l) => isUnlisted(service, l));

  const goes = service.starter === undefined ? `${service.label} speaks it if this voice knows the language.` : textGoesTo(service.label);

  function row(lang: VoiceLanguage, name: string, label: string): HTMLElement {
    const key = `cloud-speak ${lang}`;
    const isLocal = isKeptLocal(s.voice, lang);
    const model = speaksWith(s.voice, lang);
    const pick = (id: string | null) => (): void => {
      s.edit((voice) => speakHere(voice, lang, id), `menu ${key}`);
      if (id !== null) s.fetch([id]);
    };
    const locals = (): PickRow[] => rankFor(s.view.catalog.voiceModels, lang, tableLanguages(s.voice)).map((m): PickRow => ({
      id: m.id, label: m.label, lead: "laptop", ...inUse(isLocal && m.id === model), pick: pick(m.id),
      note: modelNote(s, m),
    }));
    const box = tile(s, {
      key, label: `${languageName(lang)}, speaks with`, title: isLocal ? labelOf(s, model) : name, lead: "wave",
      state: isLocal ? [loadControl(s, { key, look: "tile", what: labelOf(s, model), ids: [model] })] : [h("span", { className: "v-state", text: label })],
      content: () => ({
        groups: [
          { name: label, rows: [{ id: "service", label: name, note: goes, lead: "wave", ...inUse(!isLocal), pick: pick(null) }] },
          { name: "On this Mac", rows: locals() },
        ],
      }),
    });
    const who = isLocal ? "A voice on this Mac speaks it." : "Its voice speaks it anyway. If it sounds bad, pick a voice on this Mac.";
    const full = `${unlisted.includes(lang) ? `${unlistedNote(label)}. ` : ""}${who}`;
    if (at === "speaks-with") return setting(at, field(languageName(lang), box, full));
    const short = `${unlisted.includes(lang) ? "Not listed. " : ""}${isLocal ? "This Mac speaks it" : "Its voice speaks it"}`;
    return setting(at, field(languageName(lang), box, short, false, [{ title: languageName(lang), text: full }]));
  }

  return ownRowLanguages(s.voice, service).map((lang) => row(lang, now.name, service.label));
}
