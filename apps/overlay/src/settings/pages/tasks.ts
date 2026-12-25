import { background } from "../../lifecycle/background.js";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "../../proactive/api.js";
import { proactivitySection } from "../sections-voice.js";
import { createTasksAwake } from "../tasks-awake.js";
import { mountTasksMode } from "../tasks-mode.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const tasks: SettingsPage = {
  cards: (view, draft, _ui, cb) => [proactivitySection(view, draft, cb)],
  mount(host, { api }) {
    const root = panelRoot("tasks-root", "Tasks");
    root.hidden = true;
    host.prepend(root);
    const awake = createTasksAwake(api);
    const mode = mountTasksMode(root, api, [awake.element]);
    const refresh = (): void => {
      background(mode.refresh(), "settings");
      background(awake.refresh(), "settings");
    };
    refresh();
    return {
      controls: { proactive: { status: () => fetchProactiveStatus(api), unmute: () => unmuteToday(api), restore: (key) => restoreTrigger(api, key) } },
      onFocus: refresh,
    };
  },
};
