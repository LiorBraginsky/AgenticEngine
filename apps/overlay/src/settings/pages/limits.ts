import { background } from "../../lifecycle/background.js";
import { mountLimitsPanel } from "../limits-panel.js";
import { pageInfo } from "../page-list.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const limits: SettingsPage = {
  mount(host, { api, controller }) {
    const root = panelRoot("limits-root", pageInfo("limits").label, "lm-page");
    host.append(root);
    const panel = mountLimitsPanel(root, { api, edit: (change) => controller().edit(change) });
    return { onDraft: panel.show, onOpen: () => background(panel.refresh(), "settings") };
  },
};
