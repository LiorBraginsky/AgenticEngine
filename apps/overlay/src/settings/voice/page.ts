import { voiceMode } from "@agentic/contracts";
import { answers } from "./answers.js";
import { cloud } from "./cloud.js";
import { disk, modelsProblem, unused, unusedModels } from "./disk.js";
import { easy } from "./easy.js";
import { getVoice } from "./get-voice.js";
import type { DrawVoice, VoicePart } from "./live.js";
import { manual } from "./manual.js";
import { pickPage } from "./pick-page.js";
import { setup } from "./setup.js";
import { stage } from "./stage.js";

const MODES = { easy: (s) => [easy(s)], manual: (s) => [manual(s)], cloud } satisfies Record<string, DrawVoice>;

export const VOICE_PARTS: Readonly<Record<VoicePart, DrawVoice>> = {
  main: (s) => [stage(s), setup(s), modelsProblem(s, () => unusedModels(s.models.view(), s.voice)), ...MODES[voiceMode(s.voice)](s), answers(s), unused(s), disk(s)],
  listens: pickPage("stt"),
  speaks: pickPage("tts"),
  library: getVoice,
};
