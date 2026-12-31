import { background } from "../../lifecycle/background.js";
import { mountUsagePanel } from "../usage-panel.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const spending: SettingsPage = {
  mount(host, { api, head }) {
    const period = document.createElement("div");
    period.id = "usage-period";
    period.dataset["tab"] = "usage";
    head.append(period);
    const root = panelRoot("usage-root", "Usage", "us-panel");
    host.append(root);
    const panel = mountUsagePanel(root, { api, period });
    return { onOpen: () => background(panel.refresh(), "settings") };
  },
};
