import { mountConnectorsPanel } from "../../connectors/panel.js";
import { background } from "../../lifecycle/background.js";
import { screenSection } from "../sections-screen.js";
import { lead, panelRoot, type SettingsPage } from "./page.js";

export const connectors: SettingsPage = {
  cards: (_view, draft, _ui, cb) => [screenSection(draft, cb)],
  mount(host, { api }) {
    const root = panelRoot("connectors-root", "Connectors");
    host.prepend(lead("What Engine can read and use for you."));
    host.append(root);
    const panel = mountConnectorsPanel(root, { api });
    return { onFocus: () => background(panel.refresh(), "settings") };
  },
};
