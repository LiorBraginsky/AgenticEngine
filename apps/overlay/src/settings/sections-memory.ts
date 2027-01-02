import { MEMORY_SWITCHES } from "../onboarding/memory-step.js";
import { dropdown } from "../ui/index.js";
import { row, section, yesNo } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { modelRows } from "./model-service.js";
import { modelName, rememberWith } from "./my-models.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

function modelRow(view: SettingsView, cb: Callbacks): HTMLElement | null {
  const models = modelRows(view);
  const now = view.settings.models.memory;
  if (models.length === 0 && now === null) return null;
  const extra = now === null || models.some((m) => m.ref === now) ? [] : [{ value: now, label: modelName(view, now) }];
  const options = models.map((m) => ({
    value: m.ref,
    label: `${m.name} · ${m.service.name}`,
    ...(m.problem === undefined && m.paused !== true ? {} : { note: m.problem ?? "Paused", disabled: m.ref !== now }),
  }));
  const pick = dropdown({
    label: nameOf("memory-model"),
    name: "memory-model",
    groups: [{ options: [{ value: "", label: "Same as talking" }, ...options, ...extra] }],
    value: now ?? "",
    onChange: (ref) => cb.edit((d) => rememberWith(d, view, ref === "" ? null : ref)),
  }).el;
  pick.classList.add("st-list");
  return row("memory-model", pick, "Writes what you turned on above");
}

export function memorySection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement | null {
  const stored = draft.memory;
  const switches = stored === undefined ? [] : MEMORY_SWITCHES.map(({ key, label, line, points }) =>
    row(`memory-${key}`, yesNo(`memory-${key}`, stored[key] === "on", (on) => cb.edit((d) => { if (d.memory !== undefined) d.memory[key] = on ? "on" : "off"; })), line[stored[key] === "on" ? "on" : "off"], label, points));
  const model = modelRow({ ...view, settings: draft }, cb);
  return switches.length === 0 && model === null ? null : section("memory", "What Engine keeps", [...switches, model]);
}
