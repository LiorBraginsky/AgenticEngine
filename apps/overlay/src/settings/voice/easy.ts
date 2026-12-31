import { block, field, h, setting } from "../dom.js";
import { listed, neededModels, tableLanguages } from "./choices.js";
import type { Screen } from "./live.js";
import { loadControl } from "./load-control.js";
import { labelOf, languageName, languagesText, modelOf, sizeOf, sizeText } from "./models-text.js";
import { speakerRows } from "./speaker-rows.js";
import { helperIds, readyToTalk } from "./stage.js";

function needed(s: Screen, ids: readonly string[], verb: readonly [one: string, many: string], languages: string): { title: string; hint: string; what: string } {
  const what = listed(ids.map((id) => labelOf(s, id).replace(/ \([^)]*\)$/, "")));
  return { what, title: `${what} ${ids.length === 1 ? verb[0] : verb[1]} you`, hint: `${languages}. ${sizeText(sizeOf(s, ids))}` };
}

export function easy(s: Screen): HTMLElement {
  const { hear, speak } = neededModels(s.voice, "easy");
  const ears = needed(s, hear, ["hears", "hear"], languagesText(modelOf(s, hear[0] ?? "")?.languages ?? []));
  const mouth = needed(s, speak, ["answers", "answer"], `Speaks ${listed(tableLanguages(s.voice).map(languageName))}`);
  const title = s.island(
    () => String(readyToTalk(s)),
    () => h("span", { text: readyToTalk(s) ? "Ready to use" : "Needed on this Mac" }),
  );
  const box = block("", [
    setting("listens-with", field(ears.title, loadControl(s, { key: "easy-hear", look: "row", what: ears.what, ids: hear, helpers: helperIds(s) }), ears.hint)),
    setting("speaks-with", field(mouth.title, loadControl(s, { key: "easy-speak", look: "row", what: mouth.what, ids: speak }), mouth.hint)),
    ...speakerRows(s, speak, "easy"),
  ]);
  box.querySelector("h2")?.append(title);
  return box;
}
