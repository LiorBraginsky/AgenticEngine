/**
 * Presence ↔ Engine settings (GET/PUT /settings, PR 148). The Engine is the source of truth;
 * localStorage (prefs.ts) is the fast copy the windows paint from at boot.
 * Everything read from the Engine goes through parsePresencePref (allowlist).
 */
import { loadSettings, saveSettings, type SettingsApiDeps } from "../settings/api.js";
import { parsePresencePref, type PresencePref } from "./prefs.js";

export function samePresence(a: PresencePref, b: PresencePref): boolean {
  return a.mode === b.mode && a.character === b.character;
}

/** The presence the Engine has, or undefined when it can't be read. */
export async function readEnginePresence(api: SettingsApiDeps): Promise<PresencePref | undefined> {
  const r = await loadSettings(api);
  return r.kind === "ok" ? parsePresencePref(r.view.settings.presence) : undefined;
}

/**
 * Store a presence in the Engine without touching other settings: read the current
 * settings, replace only `presence`, write back. Returns whether the Engine took it.
 */
export async function writeEnginePresence(api: SettingsApiDeps, pref: PresencePref): Promise<boolean> {
  const r = await loadSettings(api);
  if (r.kind !== "ok") return false;
  const clean = parsePresencePref(pref);
  if (samePresence(parsePresencePref(r.view.settings.presence), clean)) return true;
  const saved = await saveSettings(api, { ...r.view.settings, presence: { ...clean } });
  return saved.kind === "ok";
}
