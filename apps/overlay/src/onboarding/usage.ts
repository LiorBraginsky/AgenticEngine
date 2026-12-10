/**
 * Main way to use the Engine (onboarding ONB-04): Talk (quick voice pill) or Type (command
 * window). Stored in the Engine's settings as `usage` ("voice" | "keyboard"; the old "both" is
 * still read, see mainWayOf). The main way locks nothing: the shell binds the palette hotkey
 * always and the voice hotkey whenever voice is on (hotkeys.rs plan). The main shortcut opens the
 * main way, so changing it swaps the two shortcuts (swapHotkeys). Picking Talk turns voice on.
 *
 * Runtime state shared (gate 2): settings.usage, settings.hotkeys and settings.voice.enabled in
 * the daemon, the shell's bound hotkeys. The widget (onboarding) only reads settings; it hands
 * the picks to main (EV_USAGE_CHOSEN), which owns settings writes (serialized with presence
 * writes, so neither whole-object PUT undoes the other) and asks the shell to re-read the hotkeys.
 */
import { HOTKEY_IDS } from "../hotkeys/notes.js";
import { backoffCeilingMs } from "../ws/backoff.js";
import { loadSettings, saveSettings, type SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_HOTKEYS, MAIN_WAYS, USAGE_MODES, type EngineSettings, type HotkeyId, type MainWay, type UsageMode } from "../settings/types.js";

/** Widget → main: the user picked a main way and/or changed hotkeys in onboarding. Payload UsageChoice. */
export const EV_USAGE_CHOSEN = "usage-chosen";

/** One label per main way, shared by onboarding and Settings. */
export const MAIN_WAY_LABELS: Readonly<Record<MainWay, string>> = { voice: "Talk", keyboard: "Type" };

export function parseUsage(x: unknown): UsageMode | undefined {
  return USAGE_MODES.find((m) => m === x);
}

export function parseMainWay(x: unknown): MainWay | undefined {
  return MAIN_WAYS.find((m) => m === x);
}

/**
 * The main way as stored. "both" (the old third choice, and the Engine's default) and a missing
 * value read as Type: their shortcuts are the Type layout (⌘⇧Space opens the window), and the
 * main shortcut must open the main way.
 */
export function mainWayOf(usage: UsageMode | undefined): MainWay {
  return usage === "voice" ? "voice" : "keyboard";
}

/**
 * The hotkeys the shell binds, in display order (hotkeys.rs plan): the palette hotkey always,
 * the voice hotkey whenever voice is on. The main way never takes a hotkey away.
 */
export function boundHotkeys(voiceOn: boolean): HotkeyId[] {
  return voiceOn ? [...HOTKEY_IDS] : ["palette"];
}

/** The command window's shortcut when the main one goes to voice (the palette may not be a bare key). */
export const SECONDARY_PALETTE = "Alt+Shift+Space";

/** One key, no modifier (PageUp, F5): only the voice hotkey may be that (daemon schema). */
function isBare(acc: string): boolean {
  return !acc.includes("+");
}

/**
 * Lior 2026-12-10: the main shortcut opens the main way. Changing the main way swaps the two
 * shortcuts, so the key that opened the old main way now opens the new one. A bare key (PageUp)
 * cannot open the command window: it gets SECONDARY_PALETTE instead.
 */
export function swapHotkeys(h: Readonly<Record<HotkeyId, string>>): Record<HotkeyId, string> {
  return paletteNotBare({ palette: h.voice, voice: h.palette });
}

/** A bare palette key is replaced by SECONDARY_PALETTE (or the default, if voice holds that). */
export function paletteNotBare(h: Readonly<Record<HotkeyId, string>>): Record<HotkeyId, string> {
  if (!isBare(h.palette)) return { ...h };
  return { ...h, palette: h.voice === SECONDARY_PALETTE ? DEFAULT_HOTKEYS.palette : SECONDARY_PALETTE };
}

/**
 * The settings with the main way changed: the shortcuts follow it (swapHotkeys) and Talk turns
 * voice on, so the main shortcut always does something. Same way again: unchanged.
 */
export function withMainWay(s: EngineSettings, way: MainWay): EngineSettings {
  const from = mainWayOf(s.usage);
  if (from === way) return { ...s, usage: way };
  const hotkeys = swapHotkeys({ ...DEFAULT_HOTKEYS, ...s.hotkeys });
  return { ...s, usage: way, hotkeys, voice: { ...s.voice, enabled: s.voice.enabled || way === "voice" } };
}

/** What onboarding hands to main: only what the user actually touched. */
export interface UsageChoice {
  usage?: MainWay;
  hotkeys?: Partial<Record<HotkeyId, string>>;
}

/** `{ usage?, hotkeys? }` from an event payload (widget → main), or undefined when it holds nothing valid. */
export function choiceFromPayload(p: unknown): UsageChoice | undefined {
  if (typeof p !== "object" || p === null) return undefined;
  const raw = p as { usage?: unknown; hotkeys?: unknown };
  const out: UsageChoice = {};
  const usage = parseMainWay(raw.usage);
  if (usage !== undefined) out.usage = usage;
  if (typeof raw.hotkeys === "object" && raw.hotkeys !== null) {
    const hk: Partial<Record<HotkeyId, string>> = {};
    for (const id of HOTKEY_IDS) {
      const v = (raw.hotkeys as Record<string, unknown>)[id];
      // Shape only: the Engine validates the accelerator itself and refuses a bad one.
      if (typeof v === "string" && v.length > 0 && v.length <= 64) hk[id] = v;
    }
    if (Object.keys(hk).length > 0) out.hotkeys = hk;
  }
  return out.usage === undefined && out.hotkeys === undefined ? undefined : out;
}

/**
 * The settings with the choice applied. Talk as the main way turns voice on (it was the user's
 * pick); Type leaves voice as it was, because the other way stays available.
 */
export function withChoice(s: EngineSettings, c: UsageChoice): EngineSettings {
  const usage = c.usage ?? s.usage;
  const voiceOn = s.voice.enabled || c.usage === "voice";
  const hotkeys = c.hotkeys === undefined ? s.hotkeys : { ...DEFAULT_HOTKEYS, ...s.hotkeys, ...c.hotkeys };
  return {
    ...s,
    ...(usage !== undefined ? { usage } : {}),
    ...(hotkeys !== undefined ? { hotkeys } : {}),
    voice: { ...s.voice, enabled: voiceOn },
  };
}

/** "unreachable" is worth retrying (the daemon may still be starting); "refused" is not. */
export type WriteOutcome = "ok" | "unreachable" | "refused";

/** Read, change only the main way, hotkeys and voice on, write back. */
export async function writeEngineUsage(api: SettingsApiDeps, choice: UsageChoice): Promise<WriteOutcome> {
  const r = await loadSettings(api);
  if (r.kind !== "ok") return r.kind === "unreachable" ? "unreachable" : "refused";
  const cur = r.view.settings;
  const next = withChoice(cur, choice);
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if (next.usage === cur.usage && next.voice.enabled === cur.voice.enabled && same(next.hotkeys, cur.hotkeys)) return "ok";
  const saved = await saveSettings(api, next);
  return saved.kind === "ok" ? "ok" : saved.kind === "unreachable" ? "unreachable" : "refused";
}

export interface PersistUsageDeps {
  write(choice: UsageChoice): Promise<WriteOutcome>;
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
export async function persistUsage(deps: PersistUsageDeps, choice: UsageChoice): Promise<boolean> {
  for (let i = 0; i < ATTEMPTS; i++) {
    if (i > 0) await deps.wait(backoffCeilingMs(i - 1, 500, 4_000));
    const outcome = await deps.write(choice);
    if (outcome === "ok") {
      deps.apply();
      return true;
    }
    if (outcome === "refused") return false;
  }
  return false;
}
