/**
 * "On this Mac", part two: the models Engine runs itself, so no other app is needed. One row per
 * model of Engine's list: size, licence, a Download button, then a progress bar while it downloads
 * (the Engine is asked again every second while one runs). Hidden when the build has no server.
 * The element is kept across the card's redraws, so a running download's row survives them.
 * DOM via createElement + textContent only.
 */
import { loadEngineModels, removeEngineModel, requestEngineDownload, type EngineModelsResult, type SettingsApiDeps } from "./api.js";
import { mountCatalogBrowser } from "./catalog-browser.js";
import { h } from "./dom.js";
import type { EngineModelEntry, EngineModelState, EngineModelsView } from "./types.js";

export interface EngineModelsPanelDeps {
  api: SettingsApiDeps;
  /** A download finished: the caller lists the models again (the new one is there now). */
  onInstalled: () => void;
  onResize?: () => void;
  /** Settings → Models: an installed model not in use can be removed, the one in use says so. */
  manage?: boolean;
  /** Text above the rows; absent: the onboarding sentence. */
  intro?: string;
  /** Tests run the poll by hand; the app uses a timer. */
  schedule?: (run: () => void) => () => void;
}

export interface EngineModelsPanel {
  el: HTMLElement;
  refresh(): void;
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
  /** Made once: a search typed in it survives the panel's redraws. */
  const browser = mountCatalogBrowser({ api: deps.api, onAdded: (r) => take(r.view), ...(deps.onResize ? { onResize: deps.onResize } : {}) });
  const browseButton = h("button", { className: "link", text: "Browse all models", attrs: { type: "button", "data-action": "browse-models" } });
  browseButton.addEventListener("click", () => {
    browsing = !browsing;
    draw();
    if (browsing) void browser.search("");
  });

  const busy = (v: EngineModelsView): boolean => Object.values(v.states).some((s) => s.state === "queued" || s.state === "downloading");

  const take = (next: EngineModelsView): void => {
    const before = view;
    view = next;
    const finished = before !== null && next.models.some((m) => before.states[m.id]?.state === "downloading" && next.states[m.id]?.state === "installed");
    draw();
    if (finished) deps.onInstalled();
    cancel?.();
    cancel = busy(next) ? schedule(() => void load()) : null;
  };

  async function load(): Promise<void> {
    const r = await loadEngineModels(deps.api);
    if (destroyed) return;
    if (r.kind === "ok") take(r.view);
  }

  const download = (id: string): Promise<void> => act(requestEngineDownload(deps.api, id));
  const remove = (id: string): Promise<void> => act(removeEngineModel(deps.api, id));

  async function act(pending: Promise<EngineModelsResult>): Promise<void> {
    error = null;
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
        const b = h("button", { className: "secondary", text: "Remove", attrs: { type: "button", "data-action": "engine-remove", "data-model": m.id } });
        b.addEventListener("click", () => void remove(m.id));
        status.push(b);
      }
    } else {
      if (st?.state === "failed") status.push(h("span", { className: "error", attrs: { "data-note": "failed" }, text: st.detail }));
      const b = h("button", { className: "secondary", text: st?.state === "failed" ? "Try again" : "Download", attrs: { type: "button", "data-action": "engine-download", "data-model": m.id } });
      b.addEventListener("click", () => void download(m.id));
      status.push(b);
    }
    return h("div", { className: "em-row", attrs: { "data-model": m.id, "data-state": st?.state ?? "missing" } }, [
      h("span", { className: "em-name", text: m.name }),
      m.recommended ? h("span", { className: "em-badge", text: "Recommended" }) : null,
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
    browseButton.textContent = browsing ? "Hide the catalogue" : "Browse all models";
    el.replaceChildren(...[
      h("p", { className: "hint", text: deps.intro ?? "Engine can also run a model itself. It downloads once and stays on this Mac." }),
      ...v.models.map((m) => row(m, v.states[m.id])),
      error !== null ? h("p", { className: "error", attrs: { "data-note": "engine-models" }, text: error }) : null,
      browseButton,
      browsing ? browser.el : null,
    ].filter((n): n is HTMLElement => n !== null));
    deps.onResize?.();
  }

  return {
    el,
    refresh: () => void load(),
    destroy(): void {
      destroyed = true;
      cancel?.();
      el.replaceChildren();
    },
  };
}
