import type { TaskRow } from "@agentic/contracts";
import type { SettingsApiDeps } from "./api.js";
import { createSettingsController, type SettingsController, type SettingsControllerDeps } from "./controller.js";
import { watchRetention, type RetentionWatch } from "./data-retention.js";
import { NOTHING_HERE } from "./mac-row.js";
import { serviceItem } from "./model-service.js";
import { createOneKey, type BrowseModels, type OneKey } from "./one-key-row.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import { createServicePage, type ServicePage } from "./service-page.js";
import { createConnectList, createServicesList } from "./services-list.js";
import type { SettingsView } from "./types.js";

export interface ModelsHarness {
  root: HTMLElement;
  macModels: HTMLElement;
  controller: SettingsController;
  retention: RetentionWatch;
  oneKey: OneKey;
  page: ServicePage;
  at(): PageId;
  went: string[];
  copied: string[];
  open(id: string): void;
  card(page?: PageId): HTMLElement;
  tick(): Promise<void>;
  close(): void;
}

export const tick = async (): Promise<void> => { for (let i = 0; i < 120; i++) await Promise.resolve(); };

export async function openModels(api: SettingsApiDeps, { browse, voice, proactive, isOpen = true, tasks = [] }: { browse?: BrowseModels; voice?: SettingsControllerDeps["voice"]; proactive?: SettingsControllerDeps["proactive"]; isOpen?: boolean; tasks?: readonly TaskRow[] } = {}): Promise<ModelsHarness> {
  const root = document.createElement("main");
  document.body.append(root);
  const went: string[] = [];
  const copied: string[] = [];
  let at: PageId = "models";
  let view: SettingsView | undefined;
  const macModels = document.createElement("section");
  const retention = watchRetention(api);
  const oneKey = createOneKey({ api, onModels: () => undefined, onChange: tell, tell: (notice) => controller.tell("service", notice), openThinks: () => go("thinks"), openSpeaks: () => go("speaks"), troubleOf: (provider) => retention.stateOf(provider).trouble?.kind, onSaved: () => controller.load() });
  const page = createServicePage({ api, oneKey, retention, macModels, open: go, rename: (to, item) => went.push(`${to} ${item.id}`), onKeys: (keys) => controller.seeKeys(keys), onSaved: () => { void controller.load(); }, draft: () => controller.draft(), forgetUndo: () => controller.forgetUndo(), tasks: () => tasks, flush: async () => {
    await controller.flush();
    return !controller.unsaved();
  } });
  const deps = { known: oneKey.known, hasServices: oneKey.hasServices, stateOf: retention.stateOf, open: go };
  const connectList = createConnectList(deps);
  const list = createServicesList({ ...deps, mac: () => NOTHING_HERE, troubleOf: (provider) => retention.stateOf(provider).trouble?.kind });
  function tell(): void {
    list.refresh();
    page.refresh();
  }
  retention.onAnswer(tell);

  function go(to: PageId, item?: PageItem): void {
    went.push(item === undefined ? to : `${to} ${item.id}${to === "service" ? "" : ` ${item.label}`}`);
    for (const part of ["service", "service-key", "service-data"] as const) if (part !== to) page.leave(part);
    at = to;
    if (to === "service" || to === "service-key" || to === "service-data") page.open(to, item);
  }

  const controller = createSettingsController({
    api, root, open: go,
    ...(proactive === undefined ? {} : { proactive }),
    timers: { set: () => 0, clear: () => undefined },
    copy: (text) => { copied.push(text); return Promise.resolve(); },
    ...(voice !== undefined ? { voice } : browse === undefined ? {} : { voice: { show: () => document.createElement("div"), browse } }),
    onSaved: (settings) => {
      page.saved(settings);
      list.saved(settings);
    },
    models: {
      show(part, next, cb) {
        view = next;
        if (part === "connect") return connectList(next);
        if (part === "thinks" || part === "get-models" || part === "model-tasks" || part === "add-for-tasks") return [];
        if (part !== "models") return [page.show(part, next, cb)];
        retention.seen(next);
        return [list.draw(next)];
      },
    },
  });
  if (isOpen) retention.opened();
  oneKey.refresh();
  oneKey.recheck();
  await controller.load();
  await tick();
  return {
    root, macModels, controller, retention, oneKey, page, went, copied, tick,
    at: () => at,
    open: (id) => { if (view !== undefined) go("service", serviceItem(view, id)); },
    card: (id = at) => root.querySelector<HTMLElement>(`[data-cards="${id}"]`)!,
    close() {
      oneKey.destroy();
      root.remove();
    },
  };
}
