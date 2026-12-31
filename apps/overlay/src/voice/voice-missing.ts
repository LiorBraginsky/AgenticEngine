import { VOICE_LIBRARIES } from "@agentic/contracts";
import { chosenModels } from "../onboarding/voice-choice.js";
import { loadSettings, loadVoiceModels, type SettingsApiDeps } from "../settings/api.js";
import { loadOf, progressText, type Load } from "../settings/voice/load.js";

export const MODEL_MISSING = "model_missing";

export interface DownloadSize {
  mb: number;
  checking: boolean;
}

async function chosenLoad(api: SettingsApiDeps): Promise<{ load: Load; checking: boolean }> {
  const [settings, models] = await Promise.all([loadSettings(api), loadVoiceModels(api)]);
  if (settings.kind !== "ok" || models.kind !== "ok" || !models.view.canDownload) return { load: { at: "unknown" }, checking: false };
  return {
    load: loadOf(models.view, { ids: chosenModels(settings.view.settings.voice), helpers: models.view.helpers.map((h) => h.id) }),
    checking: models.view.states[VOICE_LIBRARIES.id]?.state === "queued",
  };
}

export async function downloadSize(api: SettingsApiDeps): Promise<DownloadSize> {
  const { load, checking } = await chosenLoad(api);
  if (load.at === "going") return { mb: load.total - load.have, checking };
  return { mb: load.at === "missing" || load.at === "failed" ? load.mb : 0, checking };
}

export async function downloadWords(api: SettingsApiDeps): Promise<string | undefined> {
  const { load } = await chosenLoad(api);
  return load.at === "going" ? `My voice is still downloading: ${progressText(load.have, load.total)}.` : undefined;
}
