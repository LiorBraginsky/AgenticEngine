import { HOTKEY_IDS } from "../hotkeys/notes.js";
import { backoffCeilingMs } from "../ws/backoff.js";
import { updateSettings, type SettingsApiDeps } from "../settings/api.js";
import { DEFAULT_HOTKEYS, MAIN_WAYS, USAGE_MODES, type EngineSettings, type HotkeyId, type MainWay, type UsageMode } from "../settings/types.js";
import { parseMemoryAnswer, withMemoryAnswer, type MemoryAnswer } from "./memory-step.js";
import { parseVoiceChoice, withVoiceChoice, type VoiceChoice } from "./language.js";

export const EV_USAGE_CHOSEN = "usage-chosen";

export const MAIN_WAY_LABELS: Readonly<Record<MainWay, string>> = { voice: "Talk", keyboard: "Type" };

export function parseUsage(x: unknown): UsageMode | undefined {
  return USAGE_MODES.find((m) => m === x);
}

export function parseMainWay(x: unknown): MainWay | undefined {
  return MAIN_WAYS.find((m) => m === x);
}

export const SECONDARY_PALETTE = "Alt+Shift+Space";

function paletteCannotTake(acc: string): boolean {
  return !/(^|\+)(CommandOrControl|Control|Alt)\+/.test(acc);
}

export function mainWayOf(usage: UsageMode | undefined): MainWay {
  return usage === "voice" ? "voice" : "keyboard";
}

export function boundHotkeys(voiceOn: boolean): HotkeyId[] {
  return voiceOn ? [...HOTKEY_IDS] : ["palette"];
}

export function swapHotkeys(h: Readonly<Record<HotkeyId, string>>): Record<HotkeyId, string> {
  const voice = h.palette === SECONDARY_PALETTE ? DEFAULT_HOTKEYS.voice : h.palette;
  return fixPalette({ palette: h.voice, voice });
}

export function fixPalette(h: Readonly<Record<HotkeyId, string>>): Record<HotkeyId, string> {
  if (!paletteCannotTake(h.palette) && h.palette !== h.voice) return { ...h };
  return { ...h, palette: h.voice === SECONDARY_PALETTE ? DEFAULT_HOTKEYS.palette : SECONDARY_PALETTE };
}

export function shortcutsFor(
  stored: Readonly<Record<HotkeyId, string>>,
  from: MainWay,
  to: MainWay,
  edits: Readonly<Partial<Record<HotkeyId, string>>> = {},
): Record<HotkeyId, string> {
  return fixPalette({ ...(from === to ? stored : swapHotkeys(stored)), ...edits });
}

export function withVoiceOn(s: EngineSettings): EngineSettings {
  return s.voice.enabled ? s : { ...s, voice: { ...s.voice, enabled: true } };
}

export function withMainWay(s: EngineSettings, way: MainWay): EngineSettings {
  const stored = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
  return { ...s, usage: way, hotkeys: shortcutsFor(stored, mainWayOf(s.usage), way) };
}

export interface UsageChoice {
  usage?: MainWay;
  hotkeys?: Partial<Record<HotkeyId, string>>;
  voice?: VoiceChoice;
  memory?: MemoryAnswer;
}

export function choiceFromPayload(p: unknown): UsageChoice | undefined {
  if (typeof p !== "object" || p === null) return undefined;
  const raw = p as { usage?: unknown; hotkeys?: unknown; voice?: unknown; memory?: unknown };
  const out: UsageChoice = {};
  const usage = parseMainWay(raw.usage);
  if (usage !== undefined) out.usage = usage;
  const voice = parseVoiceChoice(raw.voice);
  if (voice !== undefined) out.voice = voice;
  const memory = parseMemoryAnswer(raw.memory);
  if (memory !== undefined) out.memory = memory;
  if (typeof raw.hotkeys === "object" && raw.hotkeys !== null) {
    const hk: Partial<Record<HotkeyId, string>> = {};
    for (const id of HOTKEY_IDS) {
      const v = (raw.hotkeys as Record<string, unknown>)[id];
      if (typeof v === "string" && v.length > 0 && v.length <= 64) hk[id] = v;
    }
    if (Object.keys(hk).length > 0) out.hotkeys = hk;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

export function withChoice(s0: EngineSettings, c: UsageChoice): EngineSettings {
  const s = c.voice !== undefined ? withVoiceChoice(s0, c.voice) : s0;
  const stored = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
  const from = mainWayOf(s.usage);
  const to = c.usage ?? from;
  const changesKeys = to !== from || c.hotkeys !== undefined;
  return {
    ...s,
    ...(c.usage !== undefined ? { usage: c.usage } : {}),
    ...(c.memory !== undefined ? { memory: withMemoryAnswer(s.memory, c.memory) } : {}),
    ...(changesKeys ? { hotkeys: shortcutsFor(stored, from, to, c.hotkeys) } : {}),
    voice: { ...s.voice, enabled: s.voice.enabled || c.usage === "voice" },
  };
}

export type WriteOutcome = "ok" | "unreachable" | "refused";

export async function writeEngineUsage(api: SettingsApiDeps, choice: UsageChoice): Promise<WriteOutcome> {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const saved = await updateSettings(api, ({ settings: cur }) => {
    const next = withChoice(cur, choice);
    return next.usage === cur.usage && same(next.voice, cur.voice) && same(next.hotkeys, cur.hotkeys) && same(next.memory, cur.memory) ? null : next;
  });
  if (saved.kind === "ok" || saved.kind === "unchanged") return "ok";
  return saved.kind === "unreachable" || saved.kind === "conflict" ? "unreachable" : "refused";
}

export function openMainWay(way: MainWay, picksStored: Promise<unknown>, open: Readonly<Record<MainWay, () => void>>): void {
  if (way === "voice") void picksStored.then(open.voice, open.voice);
  else open.keyboard();
}

export interface PersistUsageDeps {
  write(choice: UsageChoice): Promise<WriteOutcome>;
  apply(): void;
  download?(voice: VoiceChoice): void;
  wait(ms: number): Promise<void>;
}

const ATTEMPTS = 20;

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
