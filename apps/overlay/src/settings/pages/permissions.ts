import { background } from "../../lifecycle/background.js";
import { nameOf } from "../index-of-settings.js";
import { appsAndBackgroundSection } from "../sections-permissions.js";
import { mountTaskFolders } from "../task-folders.js";
import { mountTasksMode } from "../tasks-mode.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const permissions: SettingsPage = {
  cards: (view, draft, _ui, cb) => [appsAndBackgroundSection(view, draft, cb)],
  mount(host, { api }) {
    const modeRoot = panelRoot("task-mode-root", nameOf("task-mode"));
    modeRoot.hidden = true;
    const foldersRoot = panelRoot("task-folders-root", nameOf("task-folders"));
    foldersRoot.hidden = true;
    host.prepend(modeRoot, foldersRoot);
    const mode = mountTasksMode(modeRoot, api);
    const folders = mountTaskFolders(foldersRoot, api);
    const refresh = (): void => {
      background(mode.refresh(), "settings");
      background(folders.refresh(), "settings");
    };
    refresh();
    return { onFocus: refresh };
  },
};
