import { voiceMode } from "@agentic/contracts";
import { icon, pressRow, status } from "../../ui/index.js";
import { field, h, setting } from "../dom.js";
import { formatSize } from "../../onboarding/language.js";
import { nameOf } from "../index-of-settings.js";
import { doerOf, type VoicePart } from "../one-key.js";
import { speechJobs } from "../speech-now.js";
import { listed, neededModels } from "./choices.js";
import type { Screen } from "./live.js";
import { loadControl, loadFor } from "./load-control.js";
import { shortLabel } from "./models-text.js";
import { helperIds, readyToTalk } from "./stage.js";

const ROW_MARK = 22;
const SIDES = { listens: { setting: "listens-with", lead: "mic" }, speaks: { setting: "speaks-with", lead: "wave" } } as const;

interface Doer {
  text: string;
  isProblem?: true;
}

function chosen(s: Screen, part: VoicePart): string {
  const view = { ...s.view, settings: s.draft };
  return (doerOf({ view, services: s.services.list(), models: s.models.view() }, part) ?? "").replace(/ on this Mac$/, "");
}

function doerNow(s: Screen, part: VoicePart): Doer {
  if (!s.voice.enabled) return { text: `${chosen(s, part)}, once Voice is on` };
  const speech = s.models.view()?.speech;
  const { name, model, isMixed, problem } = speechJobs(speech)[part];
  if (problem !== undefined) return { text: problem, isProblem: true };
  if (model === undefined || isMixed === true || name === model.via) return { text: name };
  return { text: model.via === undefined ? `${name}, on this Mac` : `${name}, with ${model.via}` };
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
