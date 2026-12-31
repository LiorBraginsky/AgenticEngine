import { listen } from "@tauri-apps/api/event";
import { background } from "../../lifecycle/background.js";
import { el, icon, pressRow } from "../../ui/index.js";
import { setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { mountMonthLimit } from "../limits-panel.js";
import { pageInfo } from "../page-list.js";
import { thisMonth } from "../spending-sums.js";
import { mountUsagePanel } from "../usage-panel.js";
import { EV_SETTINGS_FOCUS, revealer } from "./models.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const spending: SettingsPage = {
  mount(host, ctx) {
    const { api, controller, open } = ctx;
    const kinds = el("span");
    const month = panelRoot("month-root", "This month");
    const where = panelRoot("usage-root", nameOf("usage-activity"), "us-panel");
    const more = panelRoot("limits-row", pageInfo("limits").label);
    more.append(setting("limits", el("div", undefined, [pressRow({ title: nameOf("limits"), sub: kinds, aside: icon("next", 14), onClick: () => open("limits") })])));
    host.append(month, where, more);

    const limit = mountMonthLimit(month, kinds, { edit: (change) => controller().edit(change) });
    const panel = mountUsagePanel(where, {
      api,
      onRead: (read) => limit.count(read.kind === "ok" ? { kind: "ok", usage: { ...read.usage, rows: thisMonth(read.usage.rows, new Date()) } } : read),
    });

    const reveal = revealer(ctx);
    let link: "none" | "reading" | "read" = "none";
    const land = (): void => {
      if (link !== "read" || !limit.known()) return;
      link = "none";
      const key = limit.toShow();
      if (key !== "total") open("limits");
      reveal(`limit-${key}`);
    };
    const refresh = async (): Promise<void> => {
      if (!(await panel.refresh())) return;
      if (link === "reading") link = "read";
      land();
    };
    const focus = (section: unknown): void => {
      if (section !== "limits") return;
      open("spending");
      link = "reading";
      background(refresh(), "settings");
    };
    focus(location.hash.slice(1));
    background(listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => focus(e.payload.section)), "settings");
    return {
      onDraft(draft) {
        limit.show(draft);
        land();
      },
      onOpen: () => background(refresh(), "settings"),
      onLeave: () => { link = "none"; },
    };
  },
};
