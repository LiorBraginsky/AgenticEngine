import type { SpeechState, TaskRow } from "@agentic/contracts";
import { listen } from "@tauri-apps/api/event";
import { background } from "../../lifecycle/background.js";
import { createTasksApi } from "../../tasks/api.js";
import { jobBand } from "../../ui/index.js";
import { mountAnswersNow, type Fix, type Job, type TroubleOf } from "../answers-now.js";
import { watchRetention } from "../data-retention.js";
import { h, refill, setting } from "../dom.js";
import { SETTINGS, type SettingId } from "../index-of-settings.js";
import type { OfferPlace } from "../get-models.js";
import { mountInstalledModels, stopsThinking, voiceHere } from "../installed-models.js";
import { NOTHING_HERE } from "../mac-row.js";
import { findsOf } from "../models-finds.js";
import { keyItem, LOCAL, serviceItem } from "../model-service.js";
import { tasksNow } from "../model-state.js";
import { mountMyModels } from "../my-models-panel.js";
import { pageInfo } from "../page-list.js";
import { createOneKey, type BrowseModels } from "../one-key-row.js";
import { keyToFix, speechService } from "../service-offer.js";
import { createServicePage } from "../service-page.js";
import { createConnectList, createServicesList } from "../services-list.js";
import { mountTaskModels } from "../task-models-panel.js";
import { taskThinking } from "../task-thinking.js";
import { createRevealer } from "../reveal.js";
import type { SettingsView } from "../types.js";
import type { ModelsPages } from "../ui-types.js";
import { panelRoot, type PageContext, type SettingsPage } from "./page.js";

export const EV_SETTINGS_FOCUS = "settings://focus";
const RECHECK_MS = 3000;

export function revealer({ head }: PageContext): ReturnType<typeof createRevealer> {
  const main = head.closest("main");
  const title = head.querySelector("h1");
  if (main === null || title === null) throw new Error("the Settings page has no title");
  return createRevealer(main, title);
}

export const models: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("models", view, cb) ?? [],
  mount(host, ctx) {
    const { api, open } = ctx;
    const nowRoot = setting("answers-now", jobBand("What Engine uses now"));
    nowRoot.id = "answers-now-root";
    const mineRoot = panelRoot("my-models-root", "My models", "st-page");
    const macRoot = setting("mac-models", panelRoot("installed-models-root", "Models on this Mac", "st-page"));
    host.prepend(nowRoot);

    let view: SettingsView | undefined;
    let speech: SpeechState | undefined;
    let tasks: readonly TaskRow[] = [];
    let thinkSame: readonly string[] = [];
    let macUse = NOTHING_HERE;
    let browse: BrowseModels | undefined;
    let redrawVoice = (): void => undefined;
    const reveal = revealer(ctx);
    const goTo = (id: SettingId): void => {
      open(SETTINGS.find((s) => s.id === id)?.page ?? "models");
      reveal(id);
    };
    const load = (): void => background(ctx.controller().load(), "settings");
    const retention = watchRetention(api);
    const troubleOf: TroubleOf = (provider) => retention.stateOf(provider).trouble?.kind;

    const oneKey = createOneKey({
      api,
      onModels: (heard) => { speech = heard.speech; band.hear(speech); },
      onChange: () => tell(),
      openThinks: () => open("thinks"),
      openSpeaks: () => open("speaks"),
      troubleOf,
      tell: (notice) => ctx.controller().tell("service", notice),
      onSaved: () => { refreshMine(); return ctx.controller().load(); },
    });
    let offersFrom: OfferPlace | undefined;
    const openOffers = (place?: OfferPlace): void => {
      offersFrom = place;
      open("get-models", { id: place === "mac" ? "more think" : "get-models", label: pageInfo("get-models").label });
      offersFrom = undefined;
    };
    const list = { known: oneKey.known, hasServices: oneKey.hasServices, stateOf: retention.stateOf, open };
    const servicesList = createServicesList({ ...list, mac: () => macUse, troubleOf });
    const installed = mountInstalledModels(macRoot, {
      api,
      onUse: (use) => {
        macUse = use;
        servicesList.refresh();
      },
      onMore: (kind) => {
        if (kind === "think") openOffers("mac");
        else browse?.(kind, `more ${kind}`);
      },
      stops: (model) => stopsThinking(view, model),
      voice: () => (view === undefined ? undefined : voiceHere(oneKey.loads, view)),
    });
    const page = createServicePage({
      api, oneKey, retention, open, rename: ctx.rename, macModels: macRoot,
      onKeys: (keys) => ctx.controller().seeKeys(keys),
      onSaved: () => { refresh(); load(); },
      draft: () => ctx.controller().draft(),
      forgetUndo: () => ctx.controller().forgetUndo(),
      tasks: () => tasks,
      flush: async () => {
        await ctx.controller().flush();
        return !ctx.controller().unsaved();
      },
    });
    const openService = (id: string): void => { if (view !== undefined) open("service", serviceItem(view, id)); };
    let isKeyAsked = false;
    const openKeyToFix = (): boolean => {
      const id = view === undefined ? undefined : keyToFix(view, troubleOf);
      if (id === undefined) return false;
      if (page.current() === id) return true;
      open("models");
      openService(id);
      return true;
    };
    const fixKey = (): void => {
      if (openKeyToFix()) return;
      open("connect");
      retention.opened();
      isKeyAsked = true;
    };
    const fixes: Record<Fix, (at: string) => void> = {
      connect: () => open("connect"),
      "add-key": openService,
      "add-credit": openService,
      "change-key": (id) => { openService(id); if (view !== undefined) open("service-key", keyItem(view, id)); },
      check: () => { refresh(); load(); },
      "mac-models": () => openService(LOCAL),
    };
    const goToJob = (job: Job): void => {
      open(job === "tasks" ? "model-tasks" : job);
    };
    const band = mountAnswersNow(nowRoot, {
      onPress: goToJob,
      onFix: (fix, at = "") => fixes[fix](at),
      serviceOf: (model) => (view === undefined ? { name: model.via ?? "On this Mac", ...(model.via === undefined ? { local: true as const } : {}) } : speechService(view, oneKey.known(view).services, model)),
    });
    const mine = mountMyModels(mineRoot, { api, onSaved: load, onAnswer: band.show, onMore: () => openOffers(), tell: (notice) => ctx.controller().tell("thinks", notice), troubleOf, tasks: () => tasks });
    const forTasks = mountTaskModels({ api, tasks: () => tasks, thinkSame: () => thinkSame, onSaved: () => { refreshMine(); load(); }, onAdd: () => open("add-for-tasks"), tell: (notice) => ctx.controller().tell("tasks", notice) });
    const tasksApi = createTasksApi(api);
    const drawTasks = (): void => {
      if (view !== undefined) band.give(tasksNow(view, tasks));
      forTasks.redraw();
      mine.redraw();
    };
    const readTasks = async (): Promise<void> => {
      const r = await tasksApi.load();
      if (r.kind === "unreachable") return;
      tasks = r.kind === "ok" ? r.reply.tasks : [];
      thinkSame = r.kind === "ok" ? (r.reply.thinkSame ?? []) : [];
      drawTasks();
    };

    const refreshMine = (): void => background(mine.refresh(), "settings");
    const connectList = createConnectList(list);
    const connectBox = h("div", { className: "st-page" });
    const drawConnect = (): void => { if (view !== undefined) refill(connectBox, connectList(view)); };

    function tell(): void {
      drawConnect();
      servicesList.refresh();
      installed.redraw();
      page.refresh();
      band.hear(speech);
      drawTasks();
      redrawVoice();
      if (isKeyAsked) openKeyToFix();
    }
    retention.onAnswer(tell);

    function refresh(): void {
      refreshMine();
      background(installed.refresh(), "settings");
    }
    let watch: ReturnType<typeof setInterval> | undefined;
    const unwatch = (): void => clearInterval(watch);
    const recheck = (): void => {
      if (document.hidden) return;
      installed.recheck();
      oneKey.recheck();
      background(readTasks(), "settings/models");
    };
    const opened = (): void => {
      retention.opened();
      unwatch();
      recheck();
      oneKey.refresh();
      watch = setInterval(recheck, RECHECK_MS);
    };
    refresh();
    oneKey.refresh();
    const focus = (section: unknown): void => {
      if (section === "quick-setup") fixKey();
      if (section === "my-models") goTo("my-models");
      if (section === "voice-models") open("get-voice");
    };
    focus(location.hash.slice(1));
    background(listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => focus(e.payload.section)), "settings");

    const pages: ModelsPages = {
      stateOf: retention.stateOf,
      show(part, next, cb) {
        view = next;
        if (part === "connect") {
          drawConnect();
          return [connectBox];
        }
        if (part === "thinks") return [mineRoot];
        if (part === "model-tasks") {
          forTasks.show(next);
          return [taskThinking(ctx.controller().draft() ?? next.settings, cb), forTasks.page];
        }
        if (part === "add-for-tasks") return [forTasks.add];
        if (part === "get-models") return [mine.offers.el];
        if (part !== "models") return [page.show(part, next, cb)];
        browse = cb.voice?.browse;
        redrawVoice = () => cb.voice?.redraw?.();
        installed.redraw();
        retention.seen(next);
        band.give(tasksNow(next, tasks));
        return [servicesList.draw(next)];
      },
    };
    return {
      controls: { models: pages },
      inner: {
        service: { onOpen: (item) => { opened(); page.open("service", item); }, onLeave: () => { unwatch(); page.leave("service"); } },
        "service-data": { onOpen: (item) => { opened(); page.open("service-data", item); }, onLeave: () => { unwatch(); page.leave("service-data"); } },
        "service-key": { onOpen: (item) => page.open("service-key", item), onLeave: () => page.leave("service-key") },
        thinks: { onOpen: opened, onLeave: () => { unwatch(); mine.left(); } },
        "model-tasks": { onOpen: opened, onLeave: () => { unwatch(); forTasks.left(); } },
        "add-for-tasks": { onOpen: () => background(forTasks.offers.open(), "settings/models"), onLeave: () => { forTasks.offers.leave(); forTasks.left(); } },
        "get-models": { onOpen: () => mine.more(offersFrom), onLeave: mine.leaveMore },
        connect: { onOpen: () => oneKey.refresh(), onLeave: () => { isKeyAsked = false; } },
      },
      onOpen: opened,
      onLeave: unwatch,
      onSaved(settings) {
        if (view !== undefined) view = { ...view, settings };
        page.saved(settings);
        servicesList.saved(settings);
        drawConnect();
        refreshMine();
        oneKey.refresh();
      },
      onLoaded: () => { if (isKeyAsked) openKeyToFix(); },
      onFocus: refresh,
      finds: () => (view === undefined ? [] : findsOf({
        known: oneKey.known(view), thinking: installed.view(),
        go: (to, item, at) => { open(to, item); if (at !== undefined) reveal(at); },
        browse,
      })),
    };
  },
};
