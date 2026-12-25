import { background } from "../../lifecycle/background.js";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "../../proactive/api.js";
import { proactivitySection } from "../sections-voice.js";
import { mountTasksMode } from "../tasks-mode.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const tasks: SettingsPage = {
  cards: (view, draft, _ui, cb) => [proactivitySection(view, draft, cb)],
  mount(host, { api }) {
    const root = panelRoot("tasks-root", "Tasks");
    root.hidden = true;
    host.prepend(root);
    const mode = mountTasksMode(root, api);
    const refresh = (): void => background(mode.refresh(), "settings");
    refresh();
    return {
      controls: { proactive: { status: () => fetchProactiveStatus(api), unmute: () => unmuteToday(api), restore: (key) => restoreTrigger(api, key) } },
      onFocus: refresh,
    };
  },
};
