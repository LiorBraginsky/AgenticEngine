/**
 * Main way to use the Engine (onboarding ONB-04): Talk (quick voice pill) or Type (command
 * window). Stored in the Engine's settings as `usage` ("voice" | "keyboard"; the old "both" is
 * still read, see mainWayOf). The main way locks nothing: the shell binds the palette hotkey
 * always and the voice hotkey whenever voice is on (hotkeys.rs plan). The main shortcut opens the
 * main way, so changing it swaps the two shortcuts (swapHotkeys). Picking Talk in onboarding
 * turns voice on (withChoice); in Settings it does not (withMainWay: voice on/off is its own
 * setting). Starting voice while it is off never turns it on (voice/auto-enable.ts).
 *
 * Runtime state shared (gate 2): settings.usage, settings.hotkeys, settings.voice.enabled and
 * (languages step, language.ts) settings.voice.stt / voice.tts.languages in the daemon, the
 * shell's bound hotkeys. The widget (onboarding) only reads settings; it hands
 * the picks to main (EV_USAGE_CHOSEN), which owns settings writes (serialized with presence
 * writes, so neither whole-object PUT undoes the other) and asks the shell to re-read the hotkeys.
 */
import { HOTKEY_IDS } from "../hotkeys/notes.js";
import { backoffCeilingMs } from "../ws/backoff.js";
import { updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_HOTKEYS, MAIN_WAYS, USAGE_MODES, type EngineSettings, type HotkeyId, type MainWay, type UsageMode } from "../settings/types.js";
import { parseVoiceChoice, withVoiceChoice, type VoiceChoice } from "./language.js";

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

/** The command window's shortcut when the main one goes to voice (the palette may not be a bare key). */
export const SECONDARY_PALETTE = "Alt+Shift+Space";

/**
 * A key the command window can't take: without ⌘, ⌃ or ⌥ (PageUp, F5, Shift+F5). Only the voice
 * hotkey may be one (daemon schema PaletteHotkey needs one of those modifiers).
 */
function paletteCannotTake(acc: string): boolean {
  return !/(^|\+)(CommandOrControl|Control|Alt)\+/.test(acc);
}

/**
 * The main way as stored: "voice" is Talk; "keyboard", the old "both" and a missing value are
 * Type (their keys are the Type layout). Never inferred from the keys.
 * Known limit: an install that picked the old "Voice only" kept the Type keys; it reads as Talk
 * until the main way is picked again (only the owner's test installs; decision log 2026-12-10).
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

/**
 * Changing the main way swaps the two shortcuts, so the key that opened the old main way opens
 * the new one (owner 2026-12-10). A voice key the window can't take (PageUp, F5) leaves the window
 * SECONDARY_PALETTE; going back, SECONDARY_PALETTE gives voice its default (PageUp) again, so a
 * round trip with the defaults ends where it began. A custom bare voice key (F5) comes back as
 * PageUp: the swap stores nothing else.
 */
export function swapHotkeys(h: Readonly<Record<HotkeyId, string>>): Record<HotkeyId, string> {
  // The window holds SECONDARY_PALETTE only because voice's key was one it can't take: give
  // voice its default back rather than ⌥⇧Space.
  const voice = h.palette === SECONDARY_PALETTE ? DEFAULT_HOTKEYS.voice : h.palette;
  return fixPalette({ palette: h.voice, voice });
}

/**
 * The palette may be neither a bare key nor the voice key (daemon schema): then it takes
 * SECONDARY_PALETTE, or the default if voice holds that.
 */
export function fixPalette(h: Readonly<Record<HotkeyId, string>>): Record<HotkeyId, string> {
  if (!paletteCannotTake(h.palette) && h.palette !== h.voice) return { ...h };
  return { ...h, palette: h.voice === SECONDARY_PALETTE ? DEFAULT_HOTKEYS.palette : SECONDARY_PALETTE };
}

/**
 * The shortcuts with the main way changed from `from` to `to`, then the user's own per-card picks
 * on top (they stay on the card they were recorded on).
 */
export function shortcutsFor(
  stored: Readonly<Record<HotkeyId, string>>,
  from: MainWay,
  to: MainWay,
  edits: Readonly<Partial<Record<HotkeyId, string>>> = {},
): Record<HotkeyId, string> {
  return fixPalette({ ...(from === to ? stored : swapHotkeys(stored)), ...edits });
}

/** Voice turned on, everything else as it was (the same object when it already is). */
export function withVoiceOn(s: EngineSettings): EngineSettings {
  return s.voice.enabled ? s : { ...s, voice: { ...s.voice, enabled: true } };
}

/**
 * Settings → Main way: only the main way and the shortcuts that follow it change. Voice on/off is
 * its own setting, so neither Talk nor Type switches it: Talk with voice off leaves the main
 * shortcut dead, and the Shortcuts tab says so and offers "Turn voice on" (sections-shortcuts.ts).
 */
export function withMainWay(s: EngineSettings, way: MainWay): EngineSettings {
  const stored = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
  return { ...s, usage: way, hotkeys: shortcutsFor(stored, mainWayOf(s.usage), way) };
}

/** What onboarding hands to main: only what the user actually touched. */
export interface UsageChoice {
  usage?: MainWay;
  /** Shortcuts recorded on a card, by card: main applies them after the main way's swap. */
  hotkeys?: Partial<Record<HotkeyId, string>>;
  /** The languages step (onboarding/language.ts): the languages listed and the models picked there. */
  voice?: VoiceChoice;
}

/** `{ usage?, hotkeys?, voice? }` from an event payload (widget → main), or undefined when it holds nothing valid. */
export function choiceFromPayload(p: unknown): UsageChoice | undefined {
  if (typeof p !== "object" || p === null) return undefined;
  const raw = p as { usage?: unknown; hotkeys?: unknown; voice?: unknown };
  const out: UsageChoice = {};
  const usage = parseMainWay(raw.usage);
  if (usage !== undefined) out.usage = usage;
  const voice = parseVoiceChoice(raw.voice);
  if (voice !== undefined) out.voice = voice;
  if (typeof raw.hotkeys === "object" && raw.hotkeys !== null) {
    const hk: Partial<Record<HotkeyId, string>> = {};
    for (const id of HOTKEY_IDS) {
      const v = (raw.hotkeys as Record<string, unknown>)[id];
      // Shape only: the Engine validates the accelerator itself and refuses a bad one.
      if (typeof v === "string" && v.length > 0 && v.length <= 64) hk[id] = v;
    }
    if (Object.keys(hk).length > 0) out.hotkeys = hk;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * The onboarding choice applied to the Engine's current settings (the same computation the
 * onboarding card shows): the main way's swap, then the recorded shortcuts. Talk turns voice on
 * here, explicitly (the first-run pick also sets voice up; withMainWay, the Settings pick, does
 * not); Type leaves voice as it was, because the other way stays available.
 * The languages step sets only the models picked there (withVoiceChoice), nothing else.
 */
export function withChoice(s0: EngineSettings, c: UsageChoice): EngineSettings {
  const s = c.voice !== undefined ? withVoiceChoice(s0, c.voice) : s0;
  const stored = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
  const from = mainWayOf(s.usage);
  const to = c.usage ?? from;
  const changesKeys = to !== from || c.hotkeys !== undefined;
  return {
    ...s,
    ...(c.usage !== undefined ? { usage: c.usage } : {}),
    ...(changesKeys ? { hotkeys: shortcutsFor(stored, from, to, c.hotkeys) } : {}),
    voice: { ...s.voice, enabled: s.voice.enabled || c.usage === "voice" },
  };
}

/** "unreachable" is worth retrying (the daemon may still be starting); "refused" is not. */
export type WriteOutcome = "ok" | "unreachable" | "refused";

/** Read, change only the main way, hotkeys, voice on and the chosen voice models, write back. */
export async function writeEngineUsage(api: SettingsApiDeps, choice: UsageChoice): Promise<WriteOutcome> {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const saved = await updateSettings(api, ({ settings: cur }) => {
    const next = withChoice(cur, choice);
    return next.usage === cur.usage && same(next.voice, cur.voice) && same(next.hotkeys, cur.hotkeys) ? null : next;
  });
  if (saved.kind === "ok" || saved.kind === "unchanged") return "ok";
  // A conflict that outlasted the retries means other writers are busy right now: worth another go.
  return saved.kind === "unreachable" || saved.kind === "conflict" ? "unreachable" : "refused";
}

/**
 * Onboarding ended: open the main way. Talk opens the pill only once the picks' write has
 * settled (persistUsage): picking Talk stores voice on (withChoice), and a voice start never turns
 * voice on by itself (voice/auto-enable.ts), so the first talk must find it stored. Stored or
 * not, it opens: if voice is still off, the pill says so. Type opens at once.
 */
export function openMainWay(way: MainWay, picksStored: Promise<unknown>, open: Readonly<Record<MainWay, () => void>>): void {
  if (way === "voice") void picksStored.then(open.voice, open.voice);
  else open.keyboard();
}

export interface PersistUsageDeps {
  write(choice: UsageChoice): Promise<WriteOutcome>;
  /** Ask the shell to re-read the hotkeys (invoke apply_hotkeys). */
  apply(): void;
  /**
   * Ask the Engine to download the voice models of this choice, as its settings now name them
   * (language.ts choiceDownloads; POST /settings/voice-models/download, one by one; it skips
   * what it has). Called once the voice choice is stored.
   */
  download?(voice: VoiceChoice): void;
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
      if (choice.voice !== undefined) deps.download?.(choice.voice);
      return true;
    }
    if (outcome === "refused") return false;
  }
  return false;
}
