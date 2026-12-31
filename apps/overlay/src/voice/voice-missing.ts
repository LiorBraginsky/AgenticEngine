import { chosenModels } from "../onboarding/voice-choice.js";
import { loadSettings, loadVoiceModels, type SettingsApiDeps } from "../settings/api.js";
import { loadOf, progressText } from "../settings/voice/load.js";

export const MODEL_MISSING = "model_missing";

export async function downloadWords(api: SettingsApiDeps): Promise<string | undefined> {
  const [settings, models] = await Promise.all([loadSettings(api), loadVoiceModels(api)]);
  if (settings.kind !== "ok" || models.kind !== "ok") return undefined;
  const load = loadOf(models.view, { ids: chosenModels(settings.view.settings.voice), helpers: models.view.helpers.map((h) => h.id) });
  return load.at === "going" ? `My voice is still downloading: ${progressText(load.have, load.total)}.` : undefined;
}
