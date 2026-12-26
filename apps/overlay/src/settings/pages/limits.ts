import { listen } from "@tauri-apps/api/event";
import { background } from "../../lifecycle/background.js";
import { mountLimitsPanel } from "../limits-panel.js";
import { EV_SETTINGS_FOCUS } from "./models.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const limits: SettingsPage = {
  mount(host, { api, controller, open }) {
    const root = panelRoot("limits-root", "Limits", "lm-page");
    host.append(root);
    const panel = mountLimitsPanel(root, { api, edit: (change) => controller().edit(change) });
    if (location.hash === "#limits") open("limits");
    background(listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => {
      if (e.payload.section === "limits") open("limits");
    }), "settings");
    return { onDraft: panel.show, onOpen: () => background(panel.refresh(), "settings") };
  },
};
