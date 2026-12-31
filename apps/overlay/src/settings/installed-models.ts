import { loadSettings, type SettingsApiDeps } from "./api.js";
import { h, heading } from "./dom.js";
import { mountEngineModelsPanel, type EngineModelsPanel } from "./engine-models-panel.js";
import { ENGINE_LOCAL_SERVER, findLocalModels } from "./local-servers.js";
import { sizeOf, type MacUse } from "./mac-row.js";
import type { EngineModelsView } from "./types.js";
import { button } from "../ui/index.js";

export interface InstalledModelsDeps {
  api: SettingsApiDeps;
  schedule?: (run: () => void) => () => void;
  onUse?: (use: MacUse) => void;
}

export interface InstalledModels {
  refresh(): Promise<void>;
  recheck(): void;
  inUse(local: boolean): void;
  open(): void;
  close(): void;
  destroy(): void;
}

function useOf({ states, usedBytes }: EngineModelsView): MacUse {
  const all = Object.values(states).filter((s) => s.state !== "missing");
  const installed = all.reduce((sum, s) => sum + (s.state === "installed" ? s.bytes : 0), 0);
  const bytes = usedBytes ?? installed;
  const unfinished = all.length === 0 && bytes > 0;
  return { bytes, unfinished, downloading: all.some((s) => s.state === "queued" || s.state === "downloading"), kept: all.length > 0 || bytes > 0 };
}

export function mountInstalledModels(el: HTMLElement, deps: InstalledModelsDeps): InstalledModels {
  let run = 0;
  let view: EngineModelsView | undefined;
  let local = false;
  let opened = false;
  let offering = false;
  const others = h("div", { className: "em-others", attrs: { "data-panel": "other-apps" } });
  const sum = h("p", { className: "hint" });
  const more = button("", { kind: "link", className: "link", onClick: () => offer(!offering), attrs: { "data-action": "download-another" } });

  const sync = (): void => {
    const { bytes, kept, unfinished } = view === undefined ? { bytes: 0, kept: false, unfinished: false } : useOf(view);
    const nothing = !kept && others.childElementCount === 0;
    sum.textContent = [
      unfinished ? `An unfinished download takes ${sizeOf(bytes)}. Download that model again to replace it.` : bytes > 0 ? `They take ${sizeOf(bytes)}.` : "",
      (view?.inUse.length ?? 0) > 0 ? "The model in use can't be removed." : "",
      nothing ? "None found right now. If yours are in another app, open that app." : "",
    ].filter((t) => t !== "").join(" ");
    sum.hidden = sum.textContent === "";
    more.textContent = offering ? "Hide the others" : kept ? "Download another" : "Download a model";
    more.hidden = view?.canDownload !== true;
    el.hidden = !(local || opened);
  };
  const panel: EngineModelsPanel = mountEngineModelsPanel({
    api: deps.api,
    manage: true,
    onInstalled: () => {},
    onResize: () => sync(),
    onView: (v) => {
      view = v;
      deps.onUse?.(useOf(v));
    },
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
  });
  const offer = (on: boolean): void => {
    offering = on;
    panel.offer(on);
    sync();
  };
  el.hidden = true;
  el.replaceChildren(heading("Models on this Mac", more), h("div", { className: "card-body" }, [sum, panel.el, others]));

  async function listOthers(): Promise<void> {
    const mine = ++run;
    const settings = await loadSettings(deps.api);
    if (settings.kind !== "ok") return;
    const servers = (settings.view.catalog.localServers ?? []).filter((s) => s.name !== ENGINE_LOCAL_SERVER);
    const found = await findLocalModels(deps.api, servers);
    if (mine !== run) return;
    const rows = found.filter((f) => f.result.reachable && f.result.models.length > 0);
    others.replaceChildren(
      ...(rows.length === 0
        ? []
        : [
            h("p", { className: "hint", text: "In other apps. Engine can use them; delete them in that app." }),
            ...rows.map((f) =>
              h("div", { className: "em-row", attrs: { "data-server": f.server.name } }, [
                h("span", { className: "em-name", text: f.server.label }),
                h("span", { className: "hint", text: f.result.reachable ? f.result.models.join(", ") : "" }),
              ]),
            ),
          ]),
    );
    sync();
  }

  return {
    async refresh() {
      panel.refresh();
      await listOthers();
    },
    recheck: panel.refresh,
    inUse(now) {
      local = now;
      sync();
    },
    open() {
      opened = true;
      sync();
    },
    close() {
      opened = false;
      offer(false);
    },
    destroy() {
      run++;
      panel.destroy();
      el.replaceChildren();
    },
  };
}
