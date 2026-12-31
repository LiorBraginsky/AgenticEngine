import { listen } from "@tauri-apps/api/event";
import { background } from "../../lifecycle/background.js";
import { mountAnswersNow, type Fix } from "../answers-now.js";
import { watchRetention } from "../data-retention.js";
import { setting } from "../dom.js";
import { mountInstalledModels } from "../installed-models.js";
import { createMacRow } from "../mac-row.js";
import type { ManagedAt } from "../model-service.js";
import { mountMyModels } from "../my-models-panel.js";
import { createOneKey } from "../one-key-row.js";
import { mountProviderSetup } from "../provider-setup.js";
import { createRevealer } from "../reveal.js";
import { servicesSection } from "../services-list.js";
import { panelRoot, type PageContext, type SettingsPage } from "./page.js";

export const EV_SETTINGS_FOCUS = "settings://focus";
const RECHECK_MS = 3000;

function revealer({ head }: PageContext): ReturnType<typeof createRevealer> {
  const main = head.closest("main");
  const title = head.querySelector("h1");
  if (main === null || title === null) throw new Error("the Settings page has no title");
  return createRevealer(main, title);
}

export const models: SettingsPage = {
  cards(view, _draft, ui, cb) {
    cb.retention?.seen(view);
    return [servicesSection(view, ui, cb)];
  },
  mount(host, ctx) {
    const { api } = ctx;
    const nowRoot = setting("answers-now", panelRoot("answers-now-root", "The model that answers you now", "an-band"));
    const mineRoot = panelRoot("my-models-root", "My models", "");
    const setupRoot = setting("services", panelRoot("quick-setup-root", "Connect a service"));
    const memoryRoot = panelRoot("memory-model-root", "Model for memory", "");
    const installedRoot = setting("mac-models", panelRoot("installed-models-root", "Models on this Mac"));
    setupRoot.hidden = true;
    host.prepend(nowRoot, mineRoot);
    host.append(setupRoot, memoryRoot, installedRoot);

    const reveal = revealer(ctx);
    const load = (): void => background(ctx.controller().load(), "settings");
    const retention = watchRetention(api);
    const setup = mountProviderSetup(setupRoot, {
      api,
      onDone: () => { load(); refresh(); },
      onKeyChanged: (provider) => { retention.keyChanged(provider); load(); },
    });
    const connect = (choice?: string): void => {
      ctx.open("models");
      setupRoot.hidden = false;
      setup.reset();
      if (choice !== undefined) setup.open(choice);
      setupRoot.scrollIntoView({ block: "start" });
    };
    const addKey = (key = ""): void => {
      const row = [...host.querySelectorAll<HTMLElement>("[data-key]")].find((r) => r.dataset["key"] === key);
      row?.scrollIntoView({ block: "center" });
      row?.querySelector<HTMLElement>('[data-action="change-key"][aria-expanded="false"]')?.click();
      host.querySelector<HTMLElement>(".key-entry input")?.focus();
    };
    const fixes: Record<Fix, (key?: string) => void> = {
      connect: () => connect(),
      "add-key": addKey,
      check: () => { refresh(); load(); },
      "mac-models": () => showInstalled(),
    };
    const manage: Record<ManagedAt, (choice?: string) => void> = {
      "mac-models": () => showInstalled(),
      servers: () => { ctx.open("advanced"); reveal("servers"); },
      setup: connect,
    };
    host.addEventListener("click", (e) => {
      const pressed = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-manage], [data-action=connect]") : null;
      const at = pressed?.dataset["manage"] as ManagedAt | undefined;
      if (at !== undefined) manage[at](pressed?.dataset["open"]);
      else if (pressed !== null) connect();
    });

    const mac = createMacRow();
    const installed = mountInstalledModels(installedRoot, { api, onUse: mac.use });
    const showInstalled = (): void => {
      installed.open();
      reveal("mac-models", installedRoot);
    };
    const band = mountAnswersNow(nowRoot, (fix, key) => fixes[fix](key));
    const mine = mountMyModels(mineRoot, { api, memory: memoryRoot, onSaved: () => { setup.refresh(); load(); }, onAnswer: (now) => { band.show(now); installed.inUse(now.service?.local === true); } });
    const oneKey = createOneKey({ api, onModels: ({ speech }) => band.hear(speech), onSaved: () => { setup.refresh(); refreshMine(); return ctx.controller().load(); } });
    const refreshMine = (): void => {
      background(mine.refresh().then(() => { if (mine.empty()) setupRoot.hidden = false; }), "settings");
    };
    const refresh = (): void => {
      refreshMine();
      background(installed.refresh(), "settings");
    };
    let watch: ReturnType<typeof setInterval> | undefined;
    const unwatch = (): void => clearInterval(watch);
    const recheck = (): void => {
      if (document.hidden) return;
      installed.recheck();
      oneKey.recheck();
    };
    refresh();
    const focus = (section: unknown): void => {
      if (section === "quick-setup") connect();
      if (section !== "my-models") return;
      ctx.open("models");
      reveal("my-models");
    };
    focus(location.hash.slice(1));
    background(listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => focus(e.payload.section)), "settings");
    return {
      controls: { retention, mac, oneKey },
      onOpen() {
        retention.opened();
        unwatch();
        recheck();
        oneKey.refresh();
        watch = setInterval(recheck, RECHECK_MS);
      },
      onLeave() {
        unwatch();
        installed.close();
      },
      onLoaded: (draft) => setup.sync(draft),
      onSaved(settings) {
        setup.sync(settings);
        setup.refresh();
        refreshMine();
        oneKey.refresh();
      },
      onFocus: refresh,
    };
  },
};
