import type { HotkeyId } from "../settings/types.js";
import { formatAccelerator } from "./accelerator.js";

export const HOTKEY_IDS: readonly HotkeyId[] = ["palette", "voice"];

export interface HotkeyProblem {
  accelerator: string;
  taken: boolean;
}
export type HotkeyProblems = Partial<Record<HotkeyId, HotkeyProblem>>;

export function parseHotkeyProblems(raw: unknown): HotkeyProblems {
  const out: HotkeyProblems = {};
  if (raw === null || typeof raw !== "object") return out;
  for (const id of HOTKEY_IDS) {
    const v = (raw as Record<string, unknown>)[id];
    if (v === null || typeof v !== "object") continue;
    const { accelerator, problem } = v as { accelerator?: unknown; problem?: unknown };
    if (typeof accelerator !== "string" || typeof problem !== "string") continue;
    out[id] = { accelerator, taken: problem === "taken" };
  }
  return out;
}

export function hotkeyNote({ accelerator, taken }: HotkeyProblem): string {
  return `${formatAccelerator(accelerator)} ${taken ? "is used by another app or by macOS. Pick another." : "can't be used as a shortcut."}`;
}

export function parseHotkeyNotes(raw: unknown): Partial<Record<HotkeyId, string>> {
  const out: Partial<Record<HotkeyId, string>> = {};
  const problems = parseHotkeyProblems(raw);
  for (const id of HOTKEY_IDS) {
    const p = problems[id];
    if (p !== undefined) out[id] = hotkeyNote(p);
  }
  return out;
}
