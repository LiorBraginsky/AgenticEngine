import { brainFields } from "./brain-fields.test-util.js";
import { createServerCard, takeOut } from "./server-card.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks, ModelsPages } from "./ui-types.js";

export function drawServers(draft: EngineSettings, edit: Callbacks["edit"]): HTMLElement {
  const host = document.createElement("div");
  for (const name of Object.keys(draft.endpoints)) host.append(createServerCard({ edit, onRemove: (own) => edit((d) => takeOut(d, own)) })(name, draft) ?? "");
  return host;
}

export const serverPages = (draft: () => EngineSettings | null): ModelsPages => ({
  show(part, view, cb) {
    return part === "service" ? [drawServers(draft() ?? view.settings, cb.edit), brainFields(view, draft() ?? view.settings, cb.edit)] : [];
  },
});
