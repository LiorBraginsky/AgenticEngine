import { invoke } from "@tauri-apps/api/core";
import { DAEMON_HTTP_BASE } from "@agentic/contracts";
import { showAppearance } from "./appearance/look.js";
import { getAppearance } from "./appearance/prefs.js";
import { background, noteBackgroundFailures } from "./lifecycle/background.js";
import { noteEvent } from "./lifecycle/note-event.js";
import { createSettingsController, type SettingsController } from "./settings/controller.js";
import { keepFresh } from "./settings/fresh.js";
import { isTyping, watchBusy } from "./settings/busy.js";
import { watchRequests } from "./settings/requests.js";
import { mountFinder } from "./settings/finder.js";
import { SETTINGS } from "./settings/index-of-settings.js";
import { PAGE_IDS, type InnerId, type PageId } from "./settings/page-list.js";
import { PAGES } from "./settings/pages/index.js";
import type { PageContext, PageHooks } from "./settings/pages/page.js";
import { connText, pageHost, render } from "./settings/render.js";
import { createRevealer, type Place } from "./settings/reveal.js";
import { mountTabs, mountTitle } from "./settings/tabs.js";
import type { ConnState } from "./settings/ui-types.js";
import { button, scrollPage, status } from "./ui/index.js";

noteBackgroundFailures(() => noteEvent(invoke, "background-failed"));

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const UP_TO: Readonly<Partial<Record<InnerId, Place>>> = { thinks: { item: "job thinks" }, listens: { item: "job listens" }, speaks: { item: "job speaks" }, "get-voice": { item: "get-voice" } };

async function readToken(): Promise<string> {
  try {
    return (await invoke<string>("read_auth_token")).trim();
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  showAppearance(getAppearance(localStorage));
  const root = byId("settings-root");
  const mainEl = byId("settings-main");
  scrollPage(mainEl);
  const title = byId("settings-title");
  const hooks = new Map<PageId, PageHooks>();
  const reveal = createRevealer(mainEl, title);
  const finder = mountFinder({ main: mainEl, others: () => [...hooks.values()].flatMap((hook) => hook.finds?.() ?? []), onPick: ({ id, open }) => {
    const at = SETTINGS.find((s) => s.id === id);
    if (at === undefined) return open?.();
    tabs.select(at.page);
    reveal(at.id);
  } });
  const back = button("", { kind: "plain", tight: true, className: "st-back", attrs: { id: "settings-back" } });
  byId("settings-head").before(back);
  const showTitle = mountTitle(title, back, (id, from) => {
    const item = tabs.item(from);
    tabs.select(id);
    if (item !== undefined) reveal({ item: item.id });
    else reveal(UP_TO[from] ?? (id === "service" ? "services" : from));
  });
  let leaveNotice = (): void => undefined;
  const tabs = mountTabs(byId("settings-sidebar"), mainEl, {
    storage: localStorage,
    header: finder.field,
    onPress: () => finder.close(),
    onRename: (id, item) => showTitle(id, id, item, true),
    onChange: (id, from, item) => {
      finder.close();
      if (id !== from) leaveNotice();
      showTitle(id, from, item);
      for (const [page, hook] of hooks) if (page !== id) hook.onLeave?.();
      hooks.get(id)?.onOpen?.(item);
    },
  });
  let conn: ConnState | undefined;
  const showConn = (c: ConnState): void => {
    if (c === conn) return;
    conn = c;
    tabs.footer.replaceChildren(status(connText(c), c === "connected" ? "ok" : c === "connecting" ? "off" : "bad"));
  };
  showConn("connecting");

  const token = await readToken();
  const requests = watchRequests((u, i) => fetch(u, i));
  const isBusy = watchBusy(mainEl, requests.isSaving);
  const api = { fetchFn: requests.fetchFn, baseUrl: DAEMON_HTTP_BASE, token };
  const ctx: PageContext = { api, head: byId("settings-head"), controller: () => controller, open: tabs.select, rename: tabs.rename };
  for (const id of PAGE_IDS) {
    const page = PAGES[id];
    const own = token !== "" || page.worksAlone ? page.mount?.(pageHost(root, id), ctx) : undefined;
    if (own !== undefined) hooks.set(id, own);
    for (const [at, hook] of Object.entries(own?.inner ?? {})) hooks.set(at as PageId, hook);
  }
  const all = [...hooks.values()];
  const controller: SettingsController = createSettingsController({
    api,
    root,
    open: tabs.select,
    onConn: showConn,
    isBusy,
    ...Object.assign({}, ...all.map((p) => p.controls)) as PageHooks["controls"],
    onDraft: (draft) => all.forEach((p) => p.onDraft?.(draft)),
    onSaved: (settings) => all.forEach((p) => p.onSaved?.(settings)),
  });
  leaveNotice = () => controller.leave();
  if (token === "") {
    showConn("no-token");
    render(root, null, null, { conn: "no-token", saving: false, dirty: false, issues: [], toast: null, hotkeyNotes: {} }, {
      edit: () => undefined, undo: () => undefined, discard: () => undefined, copy: () => undefined,
    });
    return;
  }

  const openCurrent = (): void => hooks.get(tabs.current())?.onOpen?.(tabs.item(tabs.current()));
  const loaded = (): void => {
    const draft = controller.draft();
    if (draft) all.forEach((p) => p.onLoaded?.(draft));
  };
  const load = async (): Promise<void> => {
    await controller.load();
    loaded();
  };
  const follow = async (): Promise<boolean> => {
    const isRead = await controller.follow();
    if (isRead) loaded();
    return isRead;
  };
  openCurrent();
  background(load(), "settings");
  window.addEventListener("blur", () => background(controller.flush(), "settings"));
  const readPages = (): void => {
    all.forEach((p) => p.onFocus?.());
    openCurrent();
  };
  window.addEventListener("focus", () => {
    if (isTyping(mainEl)) fresh.readLater();
    else background(load(), "settings");
    readPages();
  });
  const fresh = keepFresh({ api, controller, follow, readPages, isBusy, takeMissed: requests.takeMissed, tell: showConn });
  window.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    const t = e.target as HTMLElement | null;
    if (t && (t.matches("input:not([type=range], [type=radio], [type=checkbox]), textarea") || t.isContentEditable)) return;
    if (controller.undo()) e.preventDefault();
  });
}

background(main(), "settings");
