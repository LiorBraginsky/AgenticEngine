import { loadSettings, updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { parseAppearance, type AppearancePref, type PillPref } from "./prefs.js";

export async function readEngineAppearance(api: SettingsApiDeps): Promise<AppearancePref | undefined> {
  const r = await loadSettings(api);
  return r.kind === "ok" ? parseAppearance(r.view.settings.appearance) : undefined;
}

export async function writeEnginePill(api: SettingsApiDeps, pill: PillPref): Promise<AppearancePref | undefined> {
  const saved = await updateSettings(api, ({ settings }) => ({
    ...settings,
    appearance: { ...parseAppearance(settings.appearance), pill },
  }));
  return saved.kind === "ok" ? parseAppearance(saved.view.settings.appearance) : undefined;
}
