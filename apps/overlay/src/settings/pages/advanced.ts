import { background } from "../../lifecycle/background.js";
import { loadVoiceModels } from "../api.js";
import { setting } from "../dom.js";
import { envSection } from "../sections-env.js";
import { assistantSection, endpointsSection, modelsSection } from "../sections-models.js";
import { mountWhoPanel } from "../who-panel.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const advanced: SettingsPage = {
  cards: (view, draft, _ui, cb) => [modelsSection(view, draft, cb), endpointsSection(draft, cb), assistantSection(view, draft, cb), envSection(view)],
  mount(host, { api }) {
    const root = setting("activity-log", panelRoot("who-root", "Who answers you"));
    host.append(root);
    const labels = new Map<string, string>();
    const who = mountWhoPanel(root, { api, labelFor: (id) => labels.get(id) });
    const refresh = (): void => background(who.refresh(), "settings");
    refresh();
    background(loadVoiceModels(api).then((r) => {
      if (r.kind !== "ok") return;
      for (const m of r.view.models) labels.set(m.id, m.label);
      refresh();
    }), "settings");
    return { onFocus: refresh };
  },
};
