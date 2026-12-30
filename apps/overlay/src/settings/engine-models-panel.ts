import { loadEngineModels, removeEngineModel, requestEngineDownload, type EngineModelsResult, type SettingsApiDeps } from "./api.js";
import { mountCatalogBrowser } from "./catalog-browser.js";
import { badge } from "../ui/index.js";
import { h } from "./dom.js";
import { setupFields, type SetupFields } from "./setup-fields.js";
import type { EngineModelEntry, EngineModelState, EngineModelsView } from "./types.js";
import { background } from "../lifecycle/background.js";

export interface EngineModelsPanelDeps {
  api: SettingsApiDeps;
  fields?: SetupFields;
  onInstalled: () => void;
  onResize?: () => void;
  onView?: (view: EngineModelsView) => void;
  manage?: boolean;
  schedule?: (run: () => void) => () => void;
}

export interface EngineModelsPanel {
  el: HTMLElement;
  refresh(): void;
  offer(on: boolean): void;
  destroy(): void;
}

const POLL_MS = 1000;
const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

export function mountEngineModelsPanel(deps: EngineModelsPanelDeps): EngineModelsPanel {
  const el = h("div", { className: "em-panel", attrs: { "data-panel": "engine-models" } });
  const schedule = deps.schedule ?? ((run: () => void) => { const t = setTimeout(run, POLL_MS); return () => clearTimeout(t); });
  let view: EngineModelsView | null = null;
  let error: string | null = null;
  let cancel: (() => void) | null = null;
  let destroyed = false;
  let browsing = false;
  let offering = deps.manage !== true;
  const fields = deps.fields ?? setupFields(false);
  const browser = mountCatalogBrowser({ api: deps.api, fields, onAdded: (r) => take(r.view), ...(deps.onResize ? { onResize: deps.onResize } : {}) });
  const browseButton = fields.button("Browse all models", {
    kind: "link",
    onClick: () => {
      browsing = !browsing;
      draw();
      if (browsing) background(browser.search(""), "settings/engine-models-panel");
    },
    attrs: { "data-action": "browse-models" },
  });

  const busy = (v: EngineModelsView): boolean => Object.values(v.states).some((s) => s.state === "queued" || s.state === "downloading");

  const take = (next: EngineModelsView): void => {
    const before = view;
    view = next;
    deps.onView?.(next);
    const finished = before !== null && next.models.some((m) => before.states[m.id]?.state === "downloading" && next.states[m.id]?.state === "installed");
    if (error !== null || JSON.stringify(before) !== JSON.stringify(next)) draw();
    if (finished) deps.onInstalled();
    cancel?.();
    cancel = busy(next) ? schedule(() => background(load(), "settings/engine-models-panel")) : null;
  };

  async function load(): Promise<void> {
    const r = await loadEngineModels(deps.api);
    if (destroyed) return;
    if (r.kind === "ok") take(r.view);
  }

  const download = (id: string): Promise<void> => act(requestEngineDownload(deps.api, id));
  const remove = (id: string): Promise<void> => act(removeEngineModel(deps.api, id));

  async function act(pending: Promise<EngineModelsResult>): Promise<void> {
    if (error !== null) {
      error = null;
      draw();
    }
    const r = await pending;
    if (destroyed) return;
    if (r.kind === "ok") take(r.view);
    else {
      error = r.kind === "refused" ? r.detail : "Engine unreachable — is it running?";
      draw();
    }
  }

  function row(m: EngineModelEntry, st: EngineModelState | undefined): HTMLElement {
    const facts = [gb(m.bytes), m.licence].filter((f) => f !== "").join(" · ");
    const status: (Node | null)[] = [];
    if (st?.state === "downloading") {
      const bar = h("progress", { attrs: { max: String(m.bytes) } });
      bar.value = st.done;
      status.push(bar, h("span", { className: "hint", attrs: { "data-note": "progress" }, text: `${gb(st.done)} of ${gb(m.bytes)}` }));
    } else if (st?.state === "queued") {
      status.push(h("span", { className: "hint", text: "Waiting for the other download…" }));
    } else if (st?.state === "installed") {
      const inUse = view?.inUse.includes(m.file.replace(/\.gguf$/, "")) === true;
      status.push(h("span", { className: "vm-ok", text: inUse && deps.manage === true ? "✓ In use" : "✓ In Engine" }));
      if (deps.manage === true && !inUse) {
        status.push(fields.button("Remove", { kind: "normal", onClick: () => background(remove(m.id), "settings/engine-models-panel"), attrs: { "data-action": "engine-remove", "data-model": m.id } }));
      }
    } else {
      if (st?.state === "failed") status.push(h("span", { className: "error", attrs: { "data-note": "failed" }, text: st.detail }));
      status.push(fields.button(st?.state === "failed" ? "Try again" : "Download", { kind: "normal", onClick: () => background(download(m.id), "settings/engine-models-panel"), attrs: { "data-action": "engine-download", "data-model": m.id } }));
    }
    return h("div", { className: "em-row", attrs: { "data-model": m.id, "data-state": st?.state ?? "missing" } }, [
      h("span", { className: "em-name", text: m.name }),
      m.recommended ? badge("Recommended", { tone: "accent", className: "em-badge" }) : null,
      h("span", { className: "hint", text: `${m.note} ${facts}.` }),
      h("div", { className: "row" }, status),
    ]);
  }

  function draw(): void {
    if (view === null || !view.canDownload) {
      el.replaceChildren();
      deps.onResize?.();
      return;
    }
    const v = view;
    const shown = v.models.filter((m) => offering || (v.states[m.id]?.state ?? "missing") !== "missing");
    browseButton.textContent = browsing ? "Hide the catalogue" : "Browse all models";
    el.replaceChildren(...[
      deps.manage === true ? null : h("p", { className: "hint", text: "Engine can also run a model itself. It downloads once and stays on this Mac." }),
      ...shown.map((m) => row(m, v.states[m.id])),
      error !== null ? h("p", { className: "error", attrs: { "data-note": "engine-models" }, text: error }) : null,
      offering ? browseButton : null,
      offering && browsing ? browser.el : null,
    ].filter((n): n is HTMLElement => n !== null));
    deps.onResize?.();
  }

  return {
    el,
    refresh: () => background(load(), "settings/engine-models-panel"),
    offer(on): void {
      offering = on;
      draw();
    },
    destroy(): void {
      destroyed = true;
      cancel?.();
      el.replaceChildren();
    },
  };
}
