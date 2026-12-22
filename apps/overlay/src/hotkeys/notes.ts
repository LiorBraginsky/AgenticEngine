import type { HotkeyId } from "../settings/types.js";
import { formatAccelerator } from "./accelerator.js";

export const HOTKEY_IDS: readonly HotkeyId[] = ["palette", "voice"];

export function parseHotkeyNotes(raw: unknown): Partial<Record<HotkeyId, string>> {
  const out: Partial<Record<HotkeyId, string>> = {};
  if (raw === null || typeof raw !== "object") return out;
  for (const id of HOTKEY_IDS) {
    const v = (raw as Record<string, unknown>)[id];
    if (v === null || typeof v !== "object") continue;
    const { accelerator, problem } = v as { accelerator?: unknown; problem?: unknown };
    if (typeof accelerator !== "string" || typeof problem !== "string") continue;
    out[id] =
      problem === "taken"
        ? `${formatAccelerator(accelerator)} is used by another app or by macOS. Pick another.`
        : `${formatAccelerator(accelerator)} can't be used as a shortcut.`;
  }
  return out;
}
