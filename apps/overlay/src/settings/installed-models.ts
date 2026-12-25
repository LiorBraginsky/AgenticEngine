import { loadSettings, type SettingsApiDeps } from "./api.js";
import type { DiskUse } from "./disk-line.js";
import { h, heading } from "./dom.js";
import { mountEngineModelsPanel, type EngineModelsPanel } from "./engine-models-panel.js";
import { ENGINE_LOCAL_SERVER, findLocalModels } from "./local-servers.js";

export interface InstalledModelsDeps {
  api: SettingsApiDeps;
  schedule?: (run: () => void) => () => void;
  onDisk?: (use: DiskUse) => void;
}

export interface InstalledModels {
  refresh(): Promise<void>;
  destroy(): void;
}

export function mountInstalledModels(el: HTMLElement, deps: InstalledModelsDeps): InstalledModels {
  let run = 0;
  let used: number | undefined;
  const others = h("div", { className: "em-others", attrs: { "data-panel": "other-apps" } });
  let panelEl: HTMLElement | null = null;
  const sync = (): void => {
    el.hidden = (panelEl?.childElementCount ?? 0) === 0 && others.childElementCount === 0;
    deps.onDisk?.({ bytes: used, others: others.childElementCount > 0, listed: !el.hidden });
  };
  const panel: EngineModelsPanel = mountEngineModelsPanel({
    api: deps.api,
    manage: true,
    intro: "Engine's own models. Removing one frees its disk space; the model in use can't be removed.",
    onInstalled: () => {},
    onResize: sync,
    onView: (v) => { used = v.usedBytes; },
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
  });
  panelEl = panel.el;
  el.hidden = true;
  el.replaceChildren(heading("Models on this Mac"), h("div", { className: "card-body" }, [panel.el, others]));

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
    destroy() {
      run++;
      panel.destroy();
      el.replaceChildren();
    },
  };
}
