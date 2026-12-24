import { MEMORY_SWITCHES } from "../onboarding/memory-step.js";
import { toggle } from "../ui/ds.js";
import { field, section } from "./dom.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

export function memorySection(draft: EngineSettings, cb: Callbacks): HTMLElement | null {
  const stored = draft.memory;
  if (stored === undefined) return null;
  return section("memory", "Memory", MEMORY_SWITCHES.map(({ key, label }) => {
    const control = toggle({
      checked: stored[key] === "on",
      onChange: (on) => cb.edit((d) => { if (d.memory !== undefined) d.memory[key] = on ? "on" : "off"; }),
    });
    control.name = `memory-${key}`;
    return field(label, control);
  }));
}
