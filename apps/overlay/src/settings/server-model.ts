import { button, textField } from "../ui/index.js";
import { background } from "../lifecycle/background.js";
import type { SettingsApiDeps } from "./api.js";
import { block, field, h } from "./dom.js";
import { listModel } from "./my-models.js";
import { buildRef, needsEndpoint } from "./refs.js";
import type { SettingsView } from "./types.js";

export interface ServerModelDeps {
  api: SettingsApiDeps;
  view(): SettingsView | undefined;
  flush(): Promise<boolean>;
  onAdded(view: SettingsView): void;
}

export function serverModelForm(server: string, { api, view, flush, onAdded }: ServerModelDeps): HTMLElement {
  let typed = "";
  let isBusy = false;
  const problem = h("p", { className: "hint error", attrs: { role: "alert", "data-note": "model-not-added" } });
  problem.hidden = true;
  const fail = (text: string): void => {
    problem.textContent = text;
    problem.hidden = false;
  };

  async function add(): Promise<void> {
    const model = typed.trim();
    const vendor = view()?.catalog.providers.find((p) => needsEndpoint(p.vendor))?.vendor;
    if (isBusy || vendor === undefined) return;
    if (model === "") return fail("Type the name of the model first.");
    isBusy = true;
    problem.hidden = true;
    try {
      if (!(await flush())) return fail("The settings of this server are not saved yet. Fix them first.");
      const r = await listModel(api, { ref: buildRef({ vendor, model, endpoint: server }), name: model }, true);
      if (r.kind === "ok") onAdded(r.view);
      else fail(r.text);
    } finally {
      isBusy = false;
    }
  }

  const name = textField({ name: "server-model", value: "", placeholder: "Name of the model", onInput: (v) => { typed = v; } });
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") background(add(), "settings/server-model"); });
  const line = field("Model", h("span", { className: "row" }, [name, button("Add", { onClick: () => background(add(), "settings/server-model"), attrs: { name: "add-server-model" } })]), "As this server calls it");
  return block("Its models", [line, problem]);
}
