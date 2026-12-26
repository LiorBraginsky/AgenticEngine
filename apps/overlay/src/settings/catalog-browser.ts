import { addCatalogModel, searchCatalog, type EngineModelsResult, type SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import type { SetupFields } from "./setup-fields.js";
import type { CatalogEntry } from "./types.js";
import { background } from "../lifecycle/background.js";

export interface CatalogBrowserDeps {
  api: SettingsApiDeps;
  fields: SetupFields;
  onAdded: (r: Extract<EngineModelsResult, { kind: "ok" }>) => void;
  onResize?: () => void;
}

const count = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export function mountCatalogBrowser(deps: CatalogBrowserDeps): { el: HTMLElement; search(q: string): Promise<void> } {
  const el = h("div", { className: "em-browse", attrs: { "data-panel": "catalog" } });
  const input = deps.fields.input({ value: "", type: "search", name: "catalog-search", placeholder: "Search models", label: "Search models" });
  const go = deps.fields.button("Search", { kind: "normal", onClick: () => background(search(input.value), "settings/catalog-browser"), attrs: { "data-action": "catalog-search" } });
  const list = h("div", { className: "em-results" });
  const note = h("p", { className: "hint", attrs: { "data-note": "catalog" } });
  el.append(h("p", { className: "hint", text: "Open models from Hugging Face. Only whole model files from known publishers, never code." }), h("div", { className: "row" }, [input, go]), note, list);
  let run = 0;

  const show = (text: string): void => {
    note.textContent = text;
    deps.onResize?.();
  };

  async function add(row: CatalogEntry, b: HTMLButtonElement): Promise<void> {
    b.disabled = true;
    show("Finding the model file…");
    const r = await addCatalogModel(deps.api, row.repo, row.licence);
    b.disabled = false;
    if (r.kind === "ok") {
      show("");
      deps.onAdded(r);
    } else show(r.kind === "refused" ? r.detail : "Engine unreachable — is it running?");
  }

  function rowOf(m: CatalogEntry): HTMLElement {
    const b = deps.fields.button("Add", { kind: "normal", onClick: () => background(add(m, b), "settings/catalog-browser"), attrs: { "data-action": "catalog-add", "data-repo": m.repo } });
    const facts = [m.publisher, `${count(m.downloads)} downloads`, m.licence].filter((f) => f !== "").join(" · ");
    return h("div", { className: "em-row", attrs: { "data-repo": m.repo } }, [
      h("span", { className: "em-name", text: m.repo.slice(m.repo.indexOf("/") + 1) }),
      h("span", { className: "hint", text: facts }),
      h("div", { className: "row" }, [b]),
    ]);
  }

  async function search(q: string): Promise<void> {
    const mine = ++run;
    show("Searching…");
    const r = await searchCatalog(deps.api, q);
    if (mine !== run) return;
    if (r.kind !== "ok") {
      list.replaceChildren();
      return show("The catalogue could not be reached. Check the connection and try again.");
    }
    list.replaceChildren(...r.results.slice(0, 30).map(rowOf));
    show(r.results.length === 0 ? "Nothing found. Try other words." : "");
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") background(search(input.value), "settings/catalog-browser");
  });
  return { el, search };
}
