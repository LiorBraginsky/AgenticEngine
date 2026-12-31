import { background } from "../../lifecycle/background.js";
import { mountRulesPanel } from "../../rules/settings-panel.js";
import { setting } from "../dom.js";
import { memorySection } from "../sections-memory.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const memory: SettingsPage = {
  cards: (view, draft, _ui, cb) => [memorySection(view, draft, cb)],
  mount(host, { api }) {
    const root = setting("rules", panelRoot("rules-root", "Rules"));
    root.hidden = true;
    host.append(root);
    const rules = mountRulesPanel(root, api);
    const refresh = (): void => background(rules.refresh(), "settings");
    refresh();
    return { onFocus: refresh };
  },
};
