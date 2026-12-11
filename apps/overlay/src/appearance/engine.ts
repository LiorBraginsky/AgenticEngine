/**
 * Appearance ↔ Engine settings (GET/PUT /settings). Same pattern as presence/engine-sync.ts:
 * read the latest settings, change only what this window owns, write the whole object back.
 */
import { loadSettings, updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { parseAppearance, type AppearancePref, type PillPref } from "./prefs.js";

/** The Engine's appearance, or undefined when it can't be read. An older Engine has none: defaults. */
export async function readEngineAppearance(api: SettingsApiDeps): Promise<AppearancePref | undefined> {
  const r = await loadSettings(api);
  return r.kind === "ok" ? parseAppearance(r.view.settings.appearance) : undefined;
}

/** Store the pill's place and style without touching other settings. Returns the stored copy. */
export async function writeEnginePill(api: SettingsApiDeps, pill: PillPref): Promise<AppearancePref | undefined> {
  const saved = await updateSettings(api, ({ settings }) => ({
    ...settings,
    appearance: { ...parseAppearance(settings.appearance), pill },
  }));
  return saved.kind === "ok" ? parseAppearance(saved.view.settings.appearance) : undefined;
}
