import { listen } from "@tauri-apps/api/event";
import { background } from "../../lifecycle/background.js";
import { setting } from "../dom.js";
import { mountInstalledModels } from "../installed-models.js";
import { mountMyModels } from "../my-models-panel.js";
import { mountProviderSetup } from "../provider-setup.js";
import { keysSection } from "../sections-models.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const EV_SETTINGS_FOCUS = "settings://focus";

export const models: SettingsPage = {
  cards: (view, _draft, ui, cb) => [keysSection(view, ui, cb)],
  mount(host, ctx) {
    const { api } = ctx;
    const mineRoot = panelRoot("my-models-root", "My models", "");
    const setupRoot = setting("services", panelRoot("quick-setup-root", "How Engine thinks"));
    const installedRoot = setting("mac-models", panelRoot("installed-models-root", "Models on this Mac"));
    setupRoot.hidden = true;
    host.prepend(mineRoot, setupRoot, installedRoot);

    const load = (): void => background(ctx.controller().load(), "settings");
    const setup = mountProviderSetup(setupRoot, { api, onDone: () => { load(); refreshMine(); } });
    const connect = (): void => {
      ctx.open("models");
      setupRoot.hidden = false;
      setup.reset();
      setupRoot.scrollIntoView({ block: "start" });
    };
    const mine = mountMyModels(mineRoot, { api, onSaved: () => { setup.refresh(); load(); }, onConnect: connect });
    const refreshMine = (): void => {
      background(mine.refresh().then(() => { if (mine.empty()) setupRoot.hidden = false; }), "settings");
    };
    const installed = mountInstalledModels(installedRoot, { api });
    const refresh = (): void => {
      refreshMine();
      background(installed.refresh(), "settings");
    };
    refresh();
    if (location.hash === "#quick-setup") connect();
    background(listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => {
      if (e.payload.section === "quick-setup") connect();
    }), "settings");
    return {
      onLoaded: (draft) => setup.sync(draft),
      onSaved(settings) {
        setup.sync(settings);
        refreshMine();
      },
      onFocus: refresh,
    };
  },
};
