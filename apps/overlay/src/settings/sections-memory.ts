import { MEMORY_SWITCHES } from "../onboarding/memory-step.js";
import { row, section, yesNo } from "./dom.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

export function memorySection(draft: EngineSettings, cb: Callbacks): HTMLElement | null {
  const stored = draft.memory;
  if (stored === undefined) return null;
  return section("memory", "What Engine keeps", MEMORY_SWITCHES.map(({ key, label, hint }) => {
    return row(`memory-${key}`, yesNo(`memory-${key}`, stored[key] === "on", (on) => cb.edit((d) => { if (d.memory !== undefined) d.memory[key] = on ? "on" : "off"; })), hint, label);
  }));
}
