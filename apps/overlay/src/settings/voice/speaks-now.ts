import type { SpeechModel } from "@agentic/contracts";
import type { TooltipPoint } from "../../ui/index.js";
import { shortName } from "../speech-now.js";
import type { VoiceLanguage } from "../types.js";
import { BUILT_IN_VOICES, isSpokenByService, modelHere } from "./choices.js";
import { cloudOf, isNotListed, serviceLabel, unlistedNote } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { isReady } from "./load.js";
import { loadFor } from "./load-control.js";
import { labelOf, languageName, shortLabel } from "./models-text.js";

export interface SpeaksNow {
  text: string;
  tips: TooltipPoint[];
}

function nameIn(s: Screen, { name, via }: SpeechModel): string {
  if (via !== undefined) return via;
  const model = s.view.catalog.voiceModels.find((m) => m.label === name);
  return model === undefined ? shortName(name) : shortLabel(s, model.id);
}

export function speaksNow(s: Screen, lang: VoiceLanguage): SpeaksNow {
  const service = isSpokenByService(s.voice, lang) ? cloudOf(s.voice).speak?.service : undefined;
  const id = modelHere(s.voice, "tts", lang);
  const chosen = service === undefined ? shortLabel(s, id) : serviceLabel(s, service);
  const load = loadFor(s, { ids: [id] });
  const isLost = service === undefined && load.at === "gone";
  const isHere = service !== undefined || (isReady(load) && !isLost);
  const isUnlisted = service !== undefined && isNotListed(s, service, lang);
  const said = (text: string, why?: string): SpeaksNow => ({
    text,
    tips: [
      ...(why === undefined ? [] : [{ title: languageName(lang), text: why }]),
      ...(isUnlisted ? [{ title: "Not listed", text: `${unlistedNote(chosen)}. Its voice speaks it anyway. If it sounds bad, pick a voice on this Mac in Speaks.` }] : []),
    ],
  });
  const later = isHere ? undefined : isLost ? `${chosen} is no longer offered. Pick another voice in Speaks.` : `${chosen} speaks it once it has downloaded.`;
  if (!s.voice.enabled) return said(isLost ? "Pick another voice" : `${chosen}, once Voice is on`, later);
  const speech = s.models.view()?.speech;
  if (speech === "failed") return said("Voice did not start");
  const now = typeof speech === "object" ? speech.speaks.find((x) => x.langs.includes(lang)) : undefined;
  const builtIn = BUILT_IN_VOICES[0];
  const isByService = service !== undefined && now?.model?.via !== undefined;
  const speaker = isByService ? chosen : now !== undefined ? now.model && nameIn(s, now.model) : isHere || builtIn === undefined ? chosen : labelOf(s, builtIn);
  if (speaker === chosen) return said(`${isUnlisted ? "Not listed. " : ""}${chosen} speaks it`);
  return said(speaker === undefined ? "Nothing speaks it now" : `${speaker} speaks it now`, later ?? `${chosen} is chosen, but it does not speak this language now.`);
}
