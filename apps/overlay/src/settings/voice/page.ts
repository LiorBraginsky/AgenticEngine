import { voiceMode } from "@agentic/contracts";
import { icon, pressRow } from "../../ui/index.js";
import { block, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { speakingSpeed } from "./answers.js";
import { listed, tableLanguages } from "./choices.js";
import { disk, modelsProblem, unused, unusedModels } from "./disk.js";
import { getVoice } from "./get-voice.js";
import { jobDoor, neededHere } from "./jobs.js";
import { languages } from "./languages.js";
import type { DrawVoice, Screen, VoicePart } from "./live.js";
import { languageName } from "./models-text.js";
import { pickPage } from "./pick-page.js";
import { services } from "./services.js";
import { setup } from "./setup.js";
import { stage } from "./stage.js";

const MOST_NAMED = 4;
const ROW_MARK = 22;

function languagesDoor(s: Screen): HTMLElement {
  const mine = tableLanguages(s.voice);
  return h("section", { className: "card", attrs: { "aria-label": nameOf("languages") } }, [setting("languages", pressRow({
    title: nameOf("languages"), sub: mine.length > MOST_NAMED ? `You speak ${mine.length} languages` : listed(mine.map(languageName)),
    look: "door", lead: icon("chat", ROW_MARK), onClick: () => s.open("languages"), attrs: { name: "open languages" },
  }))]);
}

export const VOICE_PARTS: Readonly<Record<VoicePart, DrawVoice>> = {
  main: (s) => [
    stage(s),
    languagesDoor(s),
    block("Listening and speaking", [setup(s), neededHere(s), jobDoor(s, "listens"), jobDoor(s, "speaks"), speakingSpeed(s)]),
    modelsProblem(s, () => unusedModels(s.models.view(), s.voice)),
    voiceMode(s.voice) === "cloud" ? services(s) : null,
    unused(s),
    disk(s),
  ],
  languages,
  listens: pickPage("stt"),
  speaks: pickPage("tts"),
  library: getVoice,
};
