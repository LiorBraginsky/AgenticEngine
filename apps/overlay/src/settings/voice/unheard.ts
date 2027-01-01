import { DEFAULT_STT, hearsFirst, listensWith, voiceMode } from "@agentic/contracts";
import { betterListening, unheard } from "../../onboarding/model-rank.js";
import { button } from "../../ui/index.js";
import { h } from "../dom.js";
import type { VoiceLanguage } from "../types.js";
import { listed, pickListening } from "./choices.js";
import type { Screen } from "./live.js";
import { languageName, modelOf } from "./models-text.js";
import { hearingService } from "./pick.js";
import { keepMode } from "./setup.js";

function isHeardAway(s: Screen): boolean {
  const speech = s.models.view()?.speech;
  const isHere = typeof speech === "object" && speech.hears !== undefined && speech.hears.via === undefined;
  return hearingService(s.voice) !== undefined && !isHere;
}

function draw(s: Screen, languages: readonly VoiceLanguage[]): HTMLElement {
  const mode = voiceMode(s.voice);
  const first = mode === "easy" ? DEFAULT_STT : hearsFirst(s.voice);
  const ears = isHeardAway(s) ? undefined : modelOf(s, first);
  const deaf = ears === undefined ? [] : unheard(ears, languages);
  if (ears === undefined || deaf.length === 0) {
    const none = h("div");
    none.hidden = true;
    return none;
  }
  const better = mode === "easy" ? undefined : betterListening(s.view.catalog.voiceModels, languages, first);
  const moved = languages.filter((l) => deaf.includes(l) || listensWith(s.voice, l) === first);
  const use = (id: string): void => {
    s.edit((voice) => { keepMode(voice); pickListening(voice, moved, id); }, mode === "manual" ? "menu listen en" : "add-language");
    s.fetch([id]);
  };
  return h("div", { className: "v-note", attrs: { "data-note": "unheard" } }, [
    h("p", { className: "hint", text: `${ears.label} hears you first and does not know ${listed(deaf.map(languageName))}, so Engine may not notice when you speak ${deaf.length === 1 ? "it" : "them"}.` }),
    better === undefined
      ? button("Open Listens", { onClick: () => s.open("listens"), attrs: { name: "unheard" } })
      : button(`Use ${better.label}`, { onClick: () => use(better.id), attrs: { name: "unheard" } }),
  ]);
}

export const unheardNote = (s: Screen, languages: readonly VoiceLanguage[]): HTMLElement => s.island(() => String(isHeardAway(s)), () => draw(s, languages));
