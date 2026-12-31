import { background } from "../../lifecycle/background.js";
import { row } from "../dom.js";
import { openButton } from "../open-button.js";
import { mountUsagePanel } from "../usage-panel.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const spending: SettingsPage = {
  mount(host, { api, head, open }) {
    const period = document.createElement("div");
    period.id = "usage-period";
    period.dataset["tab"] = "spending";
    head.append(period);
    const root = panelRoot("usage-root", "What was spent", "us-panel");
    const more = panelRoot("limits-row", "Limits");
    more.append(row("limits", openButton("Open", () => open("limits")), "For the whole month and for each kind of work."));
    host.append(root, more);
    const panel = mountUsagePanel(root, { api, period });
    return { onOpen: () => background(panel.refresh(), "settings") };
  },
};
