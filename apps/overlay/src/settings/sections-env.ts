import { h, section } from "./dom.js";
import type { SettingsView } from "./types.js";

export function envSection(view: SettingsView): HTMLElement | null {
  if (!view.status.overriddenByEnv.length) return null;
  return section("env", "Set by the environment", [
    h("p", { className: "hint", text: `These win over the settings here: ${view.status.overriddenByEnv.join(", ")}` }),
  ]);
}
