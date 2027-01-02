import { choice, h, select, textInput } from "./dom.js";
import { buildRef, parseRef } from "./refs.js";
import type { AgentChoice, EngineSettings, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const AGENTS = ["default", "llm", "mock"] as const satisfies readonly AgentChoice[];

export function brainFields(view: SettingsView, draft: EngineSettings, edit: Callbacks["edit"]): HTMLElement {
  const parts = parseRef(draft.models.brain);
  const endpoint = Object.keys(draft.endpoints)[0] ?? "";
  const provider = select({
    label: "provider", name: "provider-brain", value: parts?.vendor ?? "",
    options: [{ value: "", label: "Engine default" }, ...view.catalog.providers.map((p) => ({ value: p.vendor, label: p.label }))],
    onChange: (vendor) => edit((d) => {
      const first = view.catalog.providers.find((p) => p.vendor === vendor)?.suggestedModels[0] ?? "";
      d.models.brain = vendor === "" ? null : buildRef({ vendor, model: parts?.vendor === vendor ? parts.model : first, endpoint });
    }),
  });
  const model = parts === null ? null : textInput("model-brain", parts.model, (v) => edit((d) => { d.models.brain = buildRef({ ...(parseRef(d.models.brain) ?? parts), model: v }); }, false));
  return h("div", {}, [choice("agent", "agent", AGENTS.map((a) => ({ value: a, label: a })), draft.agent, (v) => edit((d) => { d.agent = v; })), provider, model]);
}
