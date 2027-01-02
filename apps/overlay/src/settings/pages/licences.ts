import { background } from "../../lifecycle/background.js";
import { loadEngineModels } from "../api.js";
import { licencesOf, thinkingLicences } from "../licences.js";
import { lead, type SettingsPage } from "./page.js";

export const licences: SettingsPage = {
  cards: (view) => licencesOf(view.catalog.voiceModels),
  mount(host, { api }) {
    const thinking = document.createElement("div");
    host.prepend(lead("Engine is built with the work of these people."));
    host.append(thinking);
    const read = (): void => background(loadEngineModels(api).then((r) => {
      if (r.kind === "ok" && r.view.models.length > 0) thinking.replaceChildren(thinkingLicences(r.view.models));
    }), "settings/licences");
    read();
    return { onOpen: read };
  },
};
