/**
 * Usage mode (onboarding ONB-04): how the user calls the Engine. Stored in the Engine's
 * settings (`usage`). The app shell always binds the palette hotkey; the mode says whether the
 * voice hotkey is bound too (hotkeys.rs plan).
 *
 * Runtime state shared (gate 2): settings.usage and settings.voice.enabled in the daemon, the
 * shell's bound hotkeys. The widget (onboarding) only reads settings; it hands the pick to main
 * (EV_USAGE_CHOSEN), which owns settings writes (serialized with presence writes, so neither
 * whole-object PUT undoes the other) and is allowed to ask the shell to re-read the hotkeys.
 */
import { HOTKEY_IDS } from "../hotkeys/notes.js";
import { backoffCeilingMs } from "../ws/backoff.js";
import { loadSettings, saveSettings, type SettingsApiDeps } from "../settings/api.js";
import { USAGE_MODES, type EngineSettings, type HotkeyId, type UsageMode } from "../settings/types.js";

/** Widget → main: the user picked a usage mode in onboarding. Payload `{ usage }`. */
export const EV_USAGE_CHOSEN = "usage-chosen";

/** `{ usage }` from an event payload, or undefined. */
export function usageFromPayload(p: unknown): UsageMode | undefined {
  return parseUsage(typeof p === "object" && p !== null ? (p as { usage?: unknown }).usage : undefined);
}

/** One label per mode, shared by onboarding and Settings. */
export const USAGE_LABELS: Readonly<Record<UsageMode, string>> = { keyboard: "Keyboard", voice: "Voice only", both: "Both" };

export function parseUsage(x: unknown): UsageMode | undefined {
  return USAGE_MODES.find((m) => m === x);
}

/** The hotkeys a mode binds, in display order. The palette hotkey is in every mode (hotkeys.rs). */
export function hotkeysFor(usage: UsageMode): HotkeyId[] {
  if (usage === "keyboard") return ["palette"];
  return [...HOTKEY_IDS];
}

/** The settings with `usage` set. A mode with voice turns voice on (it was the user's pick). */
export function withUsage(s: EngineSettings, usage: UsageMode): EngineSettings {
  const voiceOn = s.voice.enabled || usage !== "keyboard";
  return { ...s, usage, voice: { ...s.voice, enabled: voiceOn } };
}

/** "unreachable" is worth retrying (the daemon may still be starting); "refused" is not. */
export type WriteOutcome = "ok" | "unreachable" | "refused";

/** Read, change only usage (and voice on), write back. */
export async function writeEngineUsage(api: SettingsApiDeps, usage: UsageMode): Promise<WriteOutcome> {
  const r = await loadSettings(api);
  if (r.kind !== "ok") return r.kind === "unreachable" ? "unreachable" : "refused";
  const next = withUsage(r.view.settings, usage);
  if (next.usage === r.view.settings.usage && next.voice.enabled === r.view.settings.voice.enabled) return "ok";
  const saved = await saveSettings(api, next);
  return saved.kind === "ok" ? "ok" : saved.kind === "unreachable" ? "unreachable" : "refused";
}

export interface PersistUsageDeps {
  write(usage: UsageMode): Promise<WriteOutcome>;
  /** Ask the shell to re-read the hotkeys (invoke apply_hotkeys). */
  apply(): void;
  wait(ms: number): Promise<void>;
}

/** ~70 s in all, at most 4 s apart once the daemon answers. */
const ATTEMPTS = 20;

/**
 * Store the pick, retrying with backoff while the Engine is still starting (first run: the
 * daemon may not be up when onboarding ends). Then apply the hotkeys once.
 */
export async function persistUsage(deps: PersistUsageDeps, usage: UsageMode): Promise<boolean> {
  for (let i = 0; i < ATTEMPTS; i++) {
    if (i > 0) await deps.wait(backoffCeilingMs(i - 1, 500, 4_000));
    const outcome = await deps.write(usage);
    if (outcome === "ok") {
      deps.apply();
      return true;
    }
    if (outcome === "refused") return false;
  }
  return false;
}
