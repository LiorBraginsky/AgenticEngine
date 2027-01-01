import { loadSettings, type SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_HOTKEYS } from "../settings/types.js";

export async function ownShortcuts(api: SettingsApiDeps): Promise<readonly string[] | undefined> {
  const r = await loadSettings(api);
  return r.kind === "ok" ? Object.values({ ...DEFAULT_HOTKEYS, ...r.view.settings.hotkeys }) : undefined;
}
