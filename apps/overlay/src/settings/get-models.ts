import type { MyModel } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { chip, textField } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { h, refill, setting } from "./dom.js";
import { mountEngineModelsPanel } from "./engine-models-panel.js";
import { findLocalModels } from "./local-servers.js";
import { modelList, type ListModel, type ModelList } from "./model-list.js";
import { serviceMark, serviceOf } from "./model-service.js";
import { change, listModel, modelName, mustStayOn, myModels, offering, talkingRef, type ListChange } from "./my-models.js";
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
    f.result.reachable && compat !== undefined ? f.result.models.map((m) => ({ id: buildRef({ vendor: compat, model: m, endpoint: f.server.name }), name: m, service: f.server.label, isLocal: true })) : [],
  );
  const mine = myModels(view).map((m) => ({ id: m.ref, name: m.name, service: serviceOf(view, m.ref).name }));
  const found = [...here, ...remote.flatMap((o) => o.models), ...mine];
  const seen = new Set<string>();
  const models = found.filter((m) => m.id.length <= MAX_REF && !seen.has(m.id) && seen.add(m.id));
  return { models, suggested: [...here.map((m) => m.id), ...remote.flatMap((o) => o.suggested)], silent: remote.flatMap((o) => o.silent) };
}

export type OfferPlace = "mac" | "services";

export interface GetModelsDeps {
  api: SettingsApiDeps;
  view(): SettingsView | undefined;
  onChange(change: ListChange): void;
  isForTasks?: boolean;
  schedule?: (run: () => void) => () => void;
}

export interface GetModels {
  readonly el: HTMLElement;
  open(place?: OfferPlace): Promise<void>;
  leave(): void;
}

const PLACES: Readonly<Record<OfferPlace, string>> = { mac: "Free, on this Mac", services: "From your services" };

export function createGetModels({ api, view, onChange, isForTasks = false, schedule }: GetModelsDeps): GetModels {
  const said = h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" } });
  const loading = h("p", { className: "hint", attrs: { role: "status" }, text: "Getting the lists of models…" });
  const none = h("p", { className: "ml-none", attrs: { "data-note": "none", role: "status" }, text: "No model fits. Clear a filter or try another word." });
  const offers = h("div", { className: "mm-offers" }, []);
  const waiting = new Map<string, boolean>();
  const fresh = new Set<string>();
  let tail: Promise<void> = Promise.resolve();
  let list: ModelList | undefined;
  let place: OfferPlace | undefined;
  let isOpen = false;
  let run = 0;
  let shown = "";

  const search = textField({ value: "", type: "search", name: "model-search", placeholder: "Search models", label: "Search models", attrs: { autocomplete: "off", spellcheck: "false" }, onInput: () => narrow() });
  search.classList.add("mm-search");
  const chips = (["mac", "services"] as const).map((p) => ({ p, el: chip(PLACES[p], { className: "ml-chip", attrs: { name: `place ${p}`, "data-place": p }, onChange: (on) => { place = on ? p : undefined; narrow(); } }) }));
  const panel = mountEngineModelsPanel({ api, shows: "offers", onInstalled: () => background(load(), "settings/get-models"), onResize: () => count(), ...(schedule ? { schedule } : {}) });
  const el = h("div", { className: "mm-add" }, [search, h("div", { className: "ml-filters" }, chips.map((c) => c.el)), said, panel.el, offers, loading, none]);
  if (!isForTasks) setting("model-offers", el);

  function count(): void {
    const local = panel.el.hidden ? 0 : panel.count();
    none.hidden = list === undefined || local + list.count() > 0 || (search.value.trim() === "" && place === undefined);
  }

  function narrow(): void {
    for (const c of chips) c.el.setAttribute("aria-pressed", String(c.p === place));
    panel.el.hidden = place === "services";
    panel.search(search.value);
    list?.narrow({ text: search.value, place });
    count();
  }

  const listed = (id: string): boolean => {
    const now = view();
    return waiting.get(id) ?? (now !== undefined && myModels(now).some((m) => m.ref === id && !(isForTasks && m.tasks === false)));
  };

  function flip(model: MyModel): void {
    const on = !listed(model.ref);
    if (waiting.size === 0) said.hidden = true;
    waiting.set(model.ref, on);
    list?.refresh();
    tail = tail.then(async () => {
      const had = view();
      const isNew = on && had !== undefined && !myModels(had).some((m) => m.ref === model.ref);
      const leaves = !on && fresh.has(model.ref) && had !== undefined && !mustStayOn(had, model.ref);
      const r = await (isForTasks && !leaves ? change(api, offering(model, on)) : listModel(api, model, on));
      if (r.kind === "ok" && isNew) fresh.add(model.ref);
      if (waiting.get(model.ref) === on) waiting.delete(model.ref);
      if (r.kind === "failed") {
        said.hidden = false;
        said.textContent = r.text;
      }
      onChange(r);
      list?.refresh();
    });
  }

  async function load(): Promise<void> {
    const start = view();
    if (start === undefined || !isOpen) return;
    const mine = ++run;
    const found = await findOffers(api, start);
    const above = new Set(isForTasks ? myModels(start).filter((m) => m.tasks === false).map((m) => m.ref) : []);
    const offer = { ...found, models: found.models.filter((m) => !above.has(m.id)) };
    if (mine !== run || !isOpen) return;
    const next = JSON.stringify(offer);
    if (next === shown) return list?.refresh();
    shown = next;
    const names = new Map(offer.models.map((m) => [m.id, m.name]));
    list = modelList({
      models: offer.models,
      suggested: offer.suggested,
      many: {
        has: listed,
        locked: (id) => !isForTasks && id === talkingRef(view() ?? start),
        flip: (id) => flip({ ref: id, name: names.get(id) ?? id }),
        mark: (id) => serviceMark(serviceOf(start, id), 18),
      },
    });
    const notes = [
      offer.silent.length > 0 ? `The full list from ${offer.silent.join(" and ")} didn't load, so here are the suggested ones.` : "",
      Object.hasOwn(start.settings.endpoints, CUSTOM_ENDPOINT) ? "To add a model from your own server, use Connect a service, then Other…" : "",
      offer.models.length === 0 ? "No connected service has a model to add. Connect one first." : "",
    ].filter((t) => t !== "");
    loading.hidden = true;
    refill(offers, [...list.nodes, ...notes.map((text) => h("p", { className: "hint", text }))]);
    narrow();
  }

  return {
    el,
    async open(at) {
      if (!isOpen) {
        isOpen = true;
        list = undefined;
        shown = "";
        fresh.clear();
        place = at;
        search.value = "";
        said.hidden = true;
        loading.hidden = false;
        offers.replaceChildren();
        narrow();
      }
      panel.refresh();
      await load();
    },
    leave() {
      isOpen = false;
      panel.rest();
    },
  };
}
