import { chosenModels } from "../onboarding/voice-choice.js";
import { loadSettings, loadVoiceModels, type SettingsApiDeps } from "../settings/api.js";
import { loadOf, progressText, type Load } from "../settings/voice/load.js";

export const MODEL_MISSING = "model_missing";

async function chosenLoad(api: SettingsApiDeps): Promise<Load> {
  const [settings, models] = await Promise.all([loadSettings(api), loadVoiceModels(api)]);
  if (settings.kind !== "ok" || models.kind !== "ok" || !models.view.canDownload) return { at: "unknown" };
  return loadOf(models.view, { ids: chosenModels(settings.view.settings.voice), helpers: models.view.helpers.map((h) => h.id) });
}

export async function downloadMb(api: SettingsApiDeps): Promise<number> {
  const load = await chosenLoad(api);
  if (load.at === "going") return load.total - load.have;
  return load.at === "missing" || load.at === "failed" ? load.mb : 0;
}

export async function downloadWords(api: SettingsApiDeps): Promise<string | undefined> {
  const load = await chosenLoad(api);
  return load.at === "going" ? `My voice is still downloading: ${progressText(load.have, load.total)}.` : undefined;
}
