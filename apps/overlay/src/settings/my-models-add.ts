import type { MyModel } from "@agentic/contracts";
import type { SettingsApiDeps } from "./api.js";
import { h, heading, setting } from "./dom.js";
import { findLocalModels } from "./local-servers.js";
import { modelList, type ListModel, type ModelList } from "./model-list.js";
import { serviceMark, serviceOf } from "./model-service.js";
import { listModel, modelName, myModels, talkingRef, type ListChange } from "./my-models.js";
import { buildRef } from "./refs.js";
import { fetchRemoteModels } from "./remote-models.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import type { ProviderEntry, SettingsView } from "./types.js";

const MAX_REF = 200;

export interface Offer {
  models: ListModel[];
  suggested: string[];
  silent: string[];
}

async function offerOf(api: SettingsApiDeps, view: SettingsView, p: ProviderEntry): Promise<Offer> {
  const service = p.name ?? p.label;
  const ref = (model: string): string => buildRef({ vendor: p.vendor, model, endpoint: p.endpoint?.name ?? "" });
  const ours = p.suggestedModels.map((id) => ({ id: ref(id), name: modelName(view, ref(id)), service: serviceOf(view, ref(id)).name }));
  const suggested = ours.map((m) => m.id);
  const all = await fetchRemoteModels(api, p.endpoint === undefined ? { provider: p.vendor } : { endpoint: p.endpoint.name });
  if (all === null || all.length === 0) return { models: ours, suggested, silent: [service] };
  return { models: all.map((m) => ({ ...m, priced: m.free || m.inPrice !== undefined, id: ref(m.id), service: serviceOf(view, ref(m.id)).name })), suggested, silent: [] };
}

export async function findOffers(api: SettingsApiDeps, view: SettingsView): Promise<Offer> {
  const ready = view.catalog.providers.filter((p) => p.connection === "api-key" && view.status.keys.some((k) => k.provider === p.keyProvider && k.state === "present"));
  const compat = view.catalog.providers.find((p) => p.connection === "local")?.vendor;
  const [locals, ...remote] = await Promise.all([findLocalModels(api, view.catalog.localServers ?? []), ...ready.map((p) => offerOf(api, view, p))]);
  const here = locals.flatMap((f) =>
    f.result.reachable && compat !== undefined ? f.result.models.map((m) => ({ id: buildRef({ vendor: compat, model: m, endpoint: f.server.name }), name: m, service: f.server.label })) : [],
  );
  const mine = myModels(view).map((m) => ({ id: m.ref, name: m.name, service: serviceOf(view, m.ref).name }));
  const found = [...here, ...remote.flatMap((o) => o.models), ...mine];
  const seen = new Set<string>();
  const models = found.filter((m) => m.id.length <= MAX_REF && !seen.has(m.id) && seen.add(m.id));
  return { models, suggested: [...here.map((m) => m.id), ...remote.flatMap((o) => o.suggested)], silent: remote.flatMap((o) => o.silent) };
}

export interface AddScreenDeps {
  api: SettingsApiDeps;
  view(): SettingsView;
  onChange(change: ListChange): void;
  onClose(): void;
}

export interface AddScreen {
  readonly el: HTMLElement;
  load(): Promise<void>;
}

export function createAddScreen(deps: AddScreenDeps): AddScreen {
  const said = h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" } });
  const body = h("div", {}, [h("p", { className: "hint", attrs: { role: "status" }, text: "Getting the lists of models…" })]);
  const back = h("button", { className: "link", text: "Back to my models", attrs: { type: "button", "data-action": "back" } });
  const done = h("button", { text: "Done", attrs: { type: "button", "data-action": "done" } });
  for (const b of [back, done]) b.addEventListener("click", deps.onClose);
  said.hidden = true;
  const el = setting("my-models", h("div", { className: "mm-add" }, [
    back,
    heading("Add a model"),
    h("p", { className: "hint", text: "From the services you connected. Tick as many as you like." }),
    body,
    said,
    h("div", { className: "row mm-end" }, [done]),
  ]));
  const waiting = new Map<string, boolean>();
  let tail: Promise<void> = Promise.resolve();
  let list: ModelList | undefined;

  const listed = (id: string): boolean => waiting.get(id) ?? myModels(deps.view()).some((m) => m.ref === id);

  function flip(model: MyModel): void {
    const on = !listed(model.ref);
    if (waiting.size === 0) said.hidden = true;
    waiting.set(model.ref, on);
    list?.refresh();
    tail = tail.then(async () => {
      const r = await listModel(deps.api, model, on);
      if (waiting.get(model.ref) === on) waiting.delete(model.ref);
      if (r.kind === "failed") {
        said.hidden = false;
        said.textContent = r.text;
      }
      deps.onChange(r);
      list?.refresh();
    });
  }

  return {
    el,
    async load() {
      const view = deps.view();
      const offer = await findOffers(deps.api, view);
      const names = new Map(offer.models.map((m) => [m.id, m.name]));
      list = modelList({
        models: offer.models,
        suggested: offer.suggested,
        many: {
          has: listed,
          locked: (id) => id === talkingRef(deps.view()),
          flip: (id) => flip({ ref: id, name: names.get(id) ?? id }),
          mark: (id) => serviceMark(serviceOf(view, id), 18),
        },
      });
      const silent = offer.silent.length > 0 ? h("p", { className: "hint", text: `The full list from ${offer.silent.join(" and ")} didn't load, so here are the suggested ones.` }) : null;
      const own = Object.hasOwn(view.settings.endpoints, CUSTOM_ENDPOINT) ? h("p", { className: "hint", text: "To add a model from your own server, use Connect a service, then Other…" }) : null;
      const none = h("p", { className: "hint", text: "No connected service has a model to add. Connect one first." });
      body.replaceChildren(...(offer.models.length === 0 ? [none] : list.nodes), ...(silent !== null ? [silent] : []), ...(own !== null ? [own] : []));
    },
  };
}
