import { mountConnectorsPanel } from "../../connectors/panel.js";
import { background } from "../../lifecycle/background.js";
import { lead, panelRoot, type SettingsPage } from "./page.js";

export const connectors: SettingsPage = {
  mount(host, { api }) {
    const root = panelRoot("connectors-root", "Connectors");
    host.append(lead("Apps that Engine can read and use for you."), root);
    const panel = mountConnectorsPanel(root, { api });
    return { onFocus: () => background(panel.refresh(), "settings") };
  },
};
