import { voiceMode, type SpeechModel } from "@agentic/contracts";
import { icon, pressRow, status } from "../../ui/index.js";
import { field, h, setting } from "../dom.js";
import { formatSize } from "../../onboarding/language.js";
import { nameOf } from "../index-of-settings.js";
import { doerOf, serviceNow, type VoicePart } from "../one-key.js";
import { speechJobs } from "../speech-now.js";
import { listed, neededModels } from "./choices.js";
import type { Screen } from "./live.js";
import { loadControl, loadFor } from "./load-control.js";
import { isShort, shortLabel } from "./models-text.js";
import { helperIds, readyToTalk } from "./stage.js";

const ROW_MARK = 22;
const MOST_NAMED = 2;
const SIDES = { listens: { setting: "listens-with", lead: "mic", many: "models", need: "hear" }, speaks: { setting: "speaks-with", lead: "wave", many: "voices", need: "speak" } } as const;

interface Doer {
  text: string;
  isProblem?: true;
}

const fitsOneLine = (count: number, text: string): boolean => count < 2 || (count === MOST_NAMED && isShort(text));
const onceOn = (who: string): string => `${who}, once Voice is on`;

function chosen(s: Screen, part: VoicePart): string {
  const view = { ...s.view, settings: s.draft };
  const services = s.services.list();
  const names = (doerOf({ view, services, models: s.models.view() }, part) ?? "").replace(/ on this Mac$/, "");
  const { many, need } = SIDES[part];
  const count = serviceNow(s.voice, services, part) === undefined ? neededModels(s.voice, voiceMode(s.voice) === "easy" ? "easy" : "manual")[need].length : 1;
  return fitsOneLine(count, onceOn(names)) ? names : `${count} ${many}`;
}

function manyOf(part: VoicePart, models: readonly SpeechModel[]): string {
  const count = `${models.length} ${SIDES[part].many}`;
  const away = models.find((m) => m.via !== undefined)?.via;
  if (away === undefined) return `${count}, on this Mac`;
  return models.every((m) => m.via === away) ? `${count}, with ${away}` : `${count}, some with ${away}`;
}

function doerNow(s: Screen, part: VoicePart): Doer {
  if (!s.voice.enabled) return { text: onceOn(chosen(s, part)) };
  const speech = s.models.view()?.speech;
  const { name, model, models = [], isMixed, problem } = speechJobs(speech)[part];
  if (problem !== undefined) return { text: problem, isProblem: true };
  const isNameOnly = model === undefined || isMixed === true || name === model.via;
  const text = isNameOnly ? name : model.via === undefined ? `${name}, on this Mac` : `${name}, with ${model.via}`;
  return { text: fitsOneLine(models.length, text) ? text : manyOf(part, models) };
}

export function jobDoor(s: Screen, part: VoicePart): HTMLElement {
  const { setting: id, lead } = SIDES[part];
  return s.island(
    () => JSON.stringify(doerNow(s, part)),
    () => {
      const { text, isProblem } = doerNow(s, part);
      return setting(id, pressRow({
        title: nameOf(id), sub: isProblem === true ? status(text, "warn") : text, look: "door", lead: icon(lead, ROW_MARK),
        onClick: () => s.open(part), attrs: { name: `open ${part}`, "data-item": `job ${part}` },
      }));
    },
  );
}

export function neededHere(s: Screen): HTMLElement {
  const { hear, speak } = neededModels(s.voice, voiceMode(s.voice));
  const query = { ids: [...hear, ...speak], helpers: helperIds(s) };
  const size = (): number => {
    const load = loadFor(s, query);
    return "mb" in load ? load.mb : load.at === "going" ? load.total : 0;
  };
  return s.island(
    () => `${readyToTalk(s)} ${size()}`,
    () => {
      const control = loadControl(s, { key: "needed", look: "row", what: "what Voice needs", ...query });
      const what = listed(query.ids.map((id) => shortLabel(s, id)));
      const row = setting("voice-setup", readyToTalk(s) ? h("div") : field("Needed on this Mac", control, `${formatSize(size())}, free`, false, what === "" ? [] : [{ title: "What it is", text: `${what}, and small files that help Engine hear you.` }]));
      row.hidden = readyToTalk(s);
      return row;
    },
  );
}
