import { button } from "../ui/index.js";
import { field, h, section } from "./dom.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

export function envSection(view: SettingsView): HTMLElement | null {
  if (!view.status.overriddenByEnv.length) return null;
  return section("env", "Set by the environment", [
    h("p", { className: "hint", text: `These win over the settings here: ${view.status.overriddenByEnv.join(", ")}` }),
  ]);
}

export function testAgentSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement | null {
  if (draft.agent !== "mock") return null;
  const off = button("Use the real model", { onClick: () => cb.edit((d) => { d.agent = "default"; }), attrs: { name: "agent-real" } });
  return section("assistant", "Developer", [field("Test agent", off, view.status.runningAgent === "mock" ? "On now, no model answers" : "Saved here, but not in use")]);
}
