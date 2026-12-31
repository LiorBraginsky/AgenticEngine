import { background } from "../../lifecycle/background.js";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "../../proactive/api.js";
import { proactivitySection } from "../sections-voice.js";
import { mountTaskFolders } from "../task-folders.js";
import { mountTasksMode } from "../tasks-mode.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const permissions: SettingsPage = {
  cards: (view, draft, _ui, cb) => [proactivitySection(view, draft, cb)],
  mount(host, { api }) {
    const root = panelRoot("tasks-root", "Tasks");
    root.hidden = true;
    const foldersRoot = panelRoot("task-folders-root", "Folders tasks may use");
    foldersRoot.hidden = true;
    host.prepend(root, foldersRoot);
    const mode = mountTasksMode(root, api);
    const folders = mountTaskFolders(foldersRoot, api);
    const refresh = (): void => {
      background(mode.refresh(), "settings");
      background(folders.refresh(), "settings");
    };
    refresh();
    return {
      controls: { proactive: { status: () => fetchProactiveStatus(api), unmute: () => unmuteToday(api), restore: (key) => restoreTrigger(api, key) } },
      onFocus: refresh,
    };
  },
};
