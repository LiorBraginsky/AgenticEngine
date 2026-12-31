import { background } from "../../lifecycle/background.js";
import { loadSettings, loadVoiceModels } from "../api.js";
import { setting } from "../dom.js";
import { envSection } from "../sections-env.js";
import { assistantSection, endpointsSection, modelsSection } from "../sections-models.js";
import type { ProviderEntry } from "../types.js";
import { mountWhoPanel } from "../who-panel.js";
import { lead, panelRoot, type SettingsPage } from "./page.js";

const openedServers = new Set<string>();

export const advanced: SettingsPage = {
  cards: (view, draft, _ui, cb) => [modelsSection(view, draft, cb), endpointsSection(draft, cb, openedServers), assistantSection(view, draft, cb), envSection(view)],
  mount(host, { api }) {
    const root = setting("activity-log", panelRoot("who-root", "Activity log"));
    host.prepend(lead("Most people never need this page."));
    host.append(root);
    const labels = new Map<string, string>();
    let providers: readonly ProviderEntry[] = [];
    const who = mountWhoPanel(root, { api, labelFor: (id) => labels.get(id), providers: () => providers });
    const refresh = (): void => background(who.refresh(), "settings");
    refresh();
    background(loadVoiceModels(api).then((r) => {
      if (r.kind !== "ok") return;
      for (const m of r.view.models) labels.set(m.id, m.label);
      refresh();
    }), "settings");
    background(loadSettings(api).then((r) => {
      if (r.kind !== "ok") return;
      providers = r.view.catalog.providers;
      refresh();
    }), "settings");
    return { onFocus: refresh };
  },
};
