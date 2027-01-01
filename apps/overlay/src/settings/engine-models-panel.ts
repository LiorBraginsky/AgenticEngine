import { loadEngineModels, removeEngineModel, requestEngineDownload, type EngineModelsResult, type SettingsApiDeps } from "./api.js";
import { mountCatalogBrowser } from "./catalog-browser.js";
import { ask, badge, button } from "../ui/index.js";
import { hasWords } from "./model-list.js";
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
  shows?: "all" | "here" | "offers";
  stops?: (model: EngineModelEntry) => string;
  schedule?: (run: () => void) => () => void;
}

export interface EngineModelsPanel {
  el: HTMLElement;
  refresh(): void;
  search(text: string): void;
  count(): number;
  rest(): void;
  destroy(): void;
}

const POLL_MS = 1000;
const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

export function mountEngineModelsPanel(deps: EngineModelsPanelDeps): EngineModelsPanel {
  const shows = deps.shows ?? "all";
  const el = h("div", { className: "em-panel", attrs: { "data-panel": "engine-models", "data-shows": shows } });
  const schedule = deps.schedule ?? ((run: () => void) => { const t = setTimeout(run, POLL_MS); return () => clearTimeout(t); });
  let view: EngineModelsView | null = null;
  let error: string | null = null;
  let cancel: (() => void) | null = null;
  let destroyed = false;
  let browsing = false;
  let wanted = "";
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
    if (JSON.stringify(before) !== JSON.stringify(next)) draw();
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

  const isUsed = (m: EngineModelEntry): boolean => view?.inUse.includes(m.file.replace(/\.gguf$/, "")) === true;
  const isHere = (m: EngineModelEntry): boolean => view?.states[m.id]?.state === "installed";
  const askToDelete = (m: EngineModelEntry): void => void ask({
    title: `Delete ${m.name}?`, text: `${deps.stops?.(m) ?? ""} This frees ${gb(m.bytes)}.`.trim(), yes: "Delete",
    onYes: () => background(remove(m.id), "settings/engine-models-panel"),
  });

  function row(m: EngineModelEntry, st: EngineModelState | undefined): HTMLElement {
    const isInstalled = st?.state === "installed";
    const about = shows === "here" && isInstalled
      ? [isUsed(m) ? "In use. Choose another model before you delete it" : "", m.licence].filter((f) => f !== "").join(". ")
      : `${m.note} ${[gb(m.bytes), m.licence].filter((f) => f !== "").join(" · ")}.`;
    const status: (Node | null)[] = [];
    if (st?.state === "downloading") {
      const bar = h("progress", { attrs: { max: String(m.bytes) } });
      bar.value = st.done;
      status.push(bar, h("span", { className: "hint", attrs: { "data-note": "progress" }, text: `${gb(st.done)} of ${gb(m.bytes)}` }));
    } else if (st?.state === "queued") {
      status.push(h("span", { className: "hint", text: "Waiting for the other download…" }));
    } else if (st?.state === "installed") {
      status.push(shows === "here" ? h("span", { className: "em-size", text: gb(m.bytes) }) : h("span", { className: "vm-ok", text: "✓ In Engine" }));
      if (shows === "here" && !isUsed(m)) {
        status.push(button("Delete", { kind: "danger", onClick: () => askToDelete(m), attrs: { "aria-label": `Delete ${m.name}`, "data-action": "engine-remove", "data-model": m.id } }));
      }
    } else {
      if (st?.state === "failed") status.push(h("span", { className: "error", attrs: { "data-note": "failed" }, text: st.detail }));
      status.push(fields.button(st?.state === "failed" ? "Try again" : "Download", { kind: "normal", onClick: () => background(download(m.id), "settings/engine-models-panel"), attrs: { "data-action": "engine-download", "data-model": m.id } }));
    }
    return h("div", { className: "em-row", attrs: { "data-model": m.id, "data-item": `mac ${m.id}`, "data-state": st?.state ?? "missing" } }, [
      h("span", { className: "em-name", text: m.name }),
      m.recommended && shows !== "here" ? badge("Recommended", { tone: "accent", className: "em-badge" }) : null,
      h("span", { className: "hint", text: about }),
      h("div", { className: "row" }, status),
    ]);
  }

  function listed(): EngineModelEntry[] {
    if (view === null || !view.canDownload) return [];
    const { models, states } = view;
    if (shows === "here") return models.filter((m) => (states[m.id]?.state ?? "missing") !== "missing");
    return models.filter((m) => (shows === "all" || !isHere(m)) && hasWords(`${m.name} ${m.note}`, wanted));
  }

  function draw(): void {
    if (view === null || !view.canDownload) {
      el.replaceChildren();
      deps.onResize?.();
      return;
    }
    const v = view;
    const shown = listed();
    browseButton.textContent = browsing ? "Hide the catalogue" : "Browse all models";
    el.replaceChildren(...[
      shows !== "all" ? null : h("p", { className: "hint", text: "Engine can also run a model itself. It downloads once and stays on this Mac." }),
      ...shown.map((m) => row(m, v.states[m.id])),
      error !== null ? h("p", { className: "error", attrs: { "data-note": "engine-models" }, text: error }) : null,
      shows === "here" ? null : browseButton,
      browsing ? browser.el : null,
    ].filter((n): n is HTMLElement => n !== null));
    deps.onResize?.();
  }

  return {
    el,
    refresh: () => background(load(), "settings/engine-models-panel"),
    search(text): void {
      if (text === wanted) return;
      wanted = text;
      draw();
    },
    count: () => listed().length,
    rest(): void {
      cancel?.();
      cancel = null;
      if (browsing) {
        browsing = false;
        draw();
      }
    },
    destroy(): void {
      destroyed = true;
      cancel?.();
      el.replaceChildren();
    },
  };
}
