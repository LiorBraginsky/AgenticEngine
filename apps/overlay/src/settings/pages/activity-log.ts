import { background } from "../../lifecycle/background.js";
import { loadSettings, loadVoiceModels } from "../api.js";
import { envSection, testAgentSection } from "../sections-env.js";
import type { SettingsView } from "../types.js";
import { mountWhoPanel } from "../who-panel.js";
import { lead, panelRoot, type SettingsPage } from "./page.js";

export const activityLog: SettingsPage = {
  cards: (view, draft, _ui, cb) => [testAgentSection(view, draft, cb), envSection(view)],
  mount(host, { api }) {
    const root = panelRoot("who-root", "Activity log", "al-log");
    host.prepend(lead("Which model answered and how long it took. Never what you said."));
    host.append(root);
    const labels = new Map<string, string>();
    let view: SettingsView | undefined;
    const who = mountWhoPanel(root, { api, labelFor: (id) => labels.get(id), view: () => view });
    const refresh = (): void => background(who.refresh(), "settings");
    const readNames = (): void => {
      background(loadVoiceModels(api).then((r) => {
        if (r.kind !== "ok") return;
        for (const m of r.view.models) labels.set(m.id, m.label);
        refresh();
      }), "settings");
      background(loadSettings(api).then((r) => {
        if (r.kind !== "ok") return;
        view = r.view;
        refresh();
      }), "settings");
    };
    refresh();
    readNames();
    return { onFocus: refresh, onOpen: readNames };
  },
};
