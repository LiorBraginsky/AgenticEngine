import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import { button, controlOf, disclosure, dropdown, hasOpenList } from "../ui/index.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { field, h, yesNo } from "./dom.js";
import { change, type ListChange } from "./my-models.js";
import { applyOffer, canAlso, consentFor, doesNow, FIRST_CHOICE, isAsApplied, missingNow, offerFor, partRows, partsOn, putBack, touchedBy, type Choice, type Known, type Offer, type PartRow, type Touched } from "./one-key.js";
import type { EngineSettings, SettingsView, VoiceModelsView } from "./types.js";
import { loadControl, type LoadScreen } from "./voice/load-control.js";
import { createVoiceModels } from "./voice/models-store.js";
import { createServices } from "./voice/services-store.js";

const CHANGED_ELSEWHERE = "These settings changed meanwhile. Look at the list again.";

export type BrowseModels = (kind: "stt" | "tts") => void;

export interface OneKeyDeps {
  api: SettingsApiDeps;
  onSaved(): Promise<void>;
  onModels(view: VoiceModelsView): void;
}

export interface OneKey {
  draw(view: SettingsView, provider: string, browse?: BrowseModels): HTMLElement;
  refresh(): void;
  recheck(): void;
  destroy(): void;
}

interface Drawn {
  above: HTMLElement[];
  sent: string;
  below: HTMLElement[];
}

export function createOneKey({ api, onSaved, onModels }: OneKeyDeps): OneKey {
  const boxes = new Map<string, HTMLElement>();
  const applied = new Map<string, Touched[]>();
  let view: SettingsView | undefined;
  let browse: BrowseModels | undefined;
  let open: { provider: string; choice: Choice } | undefined;
  let isTold = false;
  let failed: { provider: string; text: string } | undefined;
  let busy = false;
  let seen = "";
  let isLate = false;

  const models = createVoiceModels({ api, onChange: () => { onStores(); } });
  const services = createServices({ api, onChange: () => { onStores(); }, onVoices: () => undefined });
  const loads: LoadScreen = { models, ui: { asking: null }, island: (_read, draw) => draw(), set: () => undefined };

  function onStores(): void {
    const heard = models.view();
    if (heard !== null) onModels(heard);
    const now = JSON.stringify([services.list(), { ...heard, speech: undefined }, [...models.asked()]]);
    if (now === seen) return;
    seen = now;
    redraw();
  }

  function focusOn(provider: string, ...names: string[]): void {
    const named = [...(boxes.get(provider)?.querySelectorAll<HTMLElement>("[name]") ?? [])];
    names.map((name) => named.find((n) => n.getAttribute("name") === name)).find((n) => n !== undefined)?.focus();
  }

  function redraw(): void {
    for (const [provider, box] of boxes) {
      if (hasOpenList(box)) {
        isLate = true;
        continue;
      }
      const active = controlOf(document.activeElement);
      const name = box.contains(active) ? active?.getAttribute("name") : undefined;
      fill(provider, box);
      if (name) focusOn(provider, name);
    }
  }

  function catchUp(): void {
    if (!isLate) return;
    isLate = false;
    redraw();
  }

  function run(provider: string, edit: (next: EngineSettings, latest: SettingsView) => string | undefined, done: (saved: SettingsView, lostReply: Touched[] | undefined) => void, focus: string[]): void {
    if (busy) return;
    busy = true;
    failed = undefined;
    redraw();
    let wanted: Touched[] = [];
    const tracked: typeof edit = (next, latest) => {
      const refused = edit(next, latest);
      wanted = refused === undefined ? touchedBy(latest.settings, next) : [];
      return refused;
    };
    const savedAnyway = async (): Promise<SettingsView | undefined> => {
      const now = wanted.length === 0 ? undefined : await loadSettings(api);
      return now?.kind === "ok" && isAsApplied(now.view.settings, wanted) ? now.view : undefined;
    };
    const finish = async (r: ListChange): Promise<void> => {
      const saved = r.kind === "ok" ? r.view : await savedAnyway();
      if (saved !== undefined) {
        view = saved;
        done(saved, r.kind === "ok" ? undefined : wanted);
      } else if (r.kind === "failed") failed = { provider, text: `Not saved. ${r.text}` };
      await onSaved();
    };
    background(change(api, tracked).then(finish).finally(() => {
      busy = false;
      const isLost = document.activeElement === document.body || document.activeElement === null || boxes.get(provider)?.contains(document.activeElement) === true;
      redraw();
      if (isLost) focusOn(provider, ...(failed === undefined ? focus : ["one-key-apply", "one-key-back"]));
    }), "settings/one-key");
  }

  function fetchMissing(k: Known): void {
    const wanted = missingNow(k, { uses: new Set(["listens", "speaks"]) }).flatMap((m) => [...m.ids, ...m.helpers]);
    const { canDownload, states } = models.view() ?? {};
    const ids = [...new Set(wanted)].filter((id) => ["missing", "failed"].includes(states?.[id]?.state ?? ""));
    if (canDownload === true && ids.length > 0) background(models.download(ids), "settings/one-key");
  }

  function apply(provider: string, shown: SettingsView, choice: Choice): void {
    let before = shown.settings;
    run(provider, (next, latest) => {
      if (touchedBy(shown.settings, latest.settings).length > 0) return CHANGED_ELSEWHERE;
      const k = known(latest);
      const offer = offerFor(k, provider);
      before = latest.settings;
      return offer === undefined ? "Engine can't read this key now." : applyOffer(next, k, offer, choice);
    }, (saved, lostReply) => {
      applied.set(provider, lostReply ?? touchedBy(before, saved.settings));
      open = undefined;
      if (applied.get(provider)?.some((t) => t.field === "mode" || t.field === "cloud") === true) fetchMissing(known(saved));
    }, ["one-key-back", "one-key-open"]);
  }

  function undo(provider: string, touched: readonly Touched[]): void {
    run(provider, (next, latest) => (isAsApplied(latest.settings, touched) ? void putBack(next, touched) : CHANGED_ELSEWHERE), () => { applied.delete(provider); }, ["one-key-open"]);
  }

  const known = (v: SettingsView): Known => ({ view: v, services: services.list(), models: models.view() });

  function choose(provider: string, choice: Choice): void {
    open = { provider, choice };
    failed = undefined;
    redraw();
  }

  function pickInto(choice: Choice, { id, isUnder }: PartRow, value: string): Choice {
    return isUnder === true ? { ...choice, languages: { ...choice.languages, [id]: value.replace(/^model /, "") } } : { ...choice, standIn: { ...choice.standIn, [id]: value } };
  }

  function rowOf(provider: string, row: PartRow, choice: Choice): HTMLElement {
    const { id, title, line, pick, isOn } = row;
    let control: HTMLElement = h("span", { attrs: { hidden: "" } });
    if (isOn !== undefined) {
      const box = yesNo(`one-key ${id}`, isOn, (on) => choose(provider, { ...choice, on: { ...choice.on, [id]: on } }));
      box.disabled = busy;
      control = box;
    }
    if (pick !== undefined) control = dropdown({ ...(browse === undefined ? {} : { action: { label: "Browse more models", onSelect: () => browse?.(id === "listens" ? "stt" : "tts") } }), label: row.isUnder === true ? `Speaks ${title}` : title, name: `one-key ${id}`, value: pick.value, groups: [{ options: pick.options }], disabled: busy, onChange: (value) => choose(provider, pickInto(choice, row, value)), onClose: () => queueMicrotask(catchUp) }).el;
    const el = field(title, control, line);
    el.dataset["part"] = id;
    if (row.isUnder === true) el.classList.add("ok-under");
    return el;
  }

  function list(provider: string, k: Known, offer: Offer, choice: Choice): Drawn {
    const { label } = offer.service;
    const { sent, details, terms } = consentFor(k, offer, choice);
    const count = partsOn(k.view, offer, choice).length;
    const links = terms.map((t) => h("p", { attrs: { "data-note": "terms" } }, [
      h("span", { text: `${t.text} ` }),
      button(`${t.label} data terms`, { kind: "link", inText: true, onClick: () => background(openLink(api, t.at), "settings/one-key"), attrs: { name: `one-key-terms ${t.label}` } }),
    ]));
    const rows = h("div", { attrs: { role: "group", "aria-label": `Use ${label} for more` } }, partRows(k, offer, choice).map((row) => rowOf(provider, row, choice)));
    return { above: [rows], sent, below: [
      ...(details.length + links.length === 0 ? [] : [h("div", { className: "ok-more" }, [disclosure({ label: "What else is sent, and data terms", name: "one-key-details", isOpen: isTold, onToggle: (on) => { isTold = on; } }, [...details.map((text) => h("p", { text })), ...links])])]),
      h("div", { className: "ok-actions" }, [
        button(count === 0 ? `Use ${label}` : count === 1 ? `Use ${label} for this` : `Use ${label} for these ${count}`, { kind: "primary", disabled: busy || count === 0, onClick: () => apply(provider, k.view, choice), attrs: { name: "one-key-apply" } }),
        button("Not now", { disabled: busy, onClick: () => { open = undefined; failed = undefined; redraw(); focusOn(provider, "one-key-open"); }, attrs: { name: "one-key-close" } }),
      ]),
    ] };
  }

  function summary(provider: string, k: Known, offer: Offer | undefined): HTMLElement[] {
    const touched = applied.get(provider) ?? [];
    const back = isAsApplied(k.view.settings, touched) ? button("Put back what I had", { disabled: busy, onClick: () => undo(provider, touched), attrs: { name: "one-key-back" } }) : null;
    if (offer === undefined) return back === null ? [] : [h("div", { className: "ok-actions" }, [back])];
    const { label } = offer.service;
    const more = canAlso(offer);
    const isVoiceOurs = offer.uses.has("listens") || offer.uses.has("speaks");
    const does = back !== null || isVoiceOurs ? doesNow(k.view, offer) : "";
    if (does === "" && more === undefined && back === null) return [];
    return [
      h("div", { className: "ok-line" }, [
        h("p", { className: "hint", attrs: { role: "status", "data-note": "one-key" }, text: [does, more].filter(Boolean).join(" ") }),
        h("div", { className: "ok-actions" }, [
          more === undefined ? null : button(`Use ${label} for more`, { disabled: busy, onClick: () => { isTold = false; choose(provider, FIRST_CHOICE); boxes.get(provider)?.querySelector<HTMLElement>("input, button")?.focus(); }, attrs: { name: "one-key-open", "aria-expanded": "false" } }),
          back,
        ]),
      ]),
      ...missingNow(k, offer).map((m) => h("div", { className: "ok-line", attrs: { "data-missing": m.key } }, [h("p", { className: "hint", text: m.text }), loadControl(loads, { ...m, look: "row" })])),
    ];
  }

  function fill(provider: string, box: HTMLElement): void {
    if (view === undefined) return;
    const k = known(view);
    const offer = offerFor(k, provider);
    const isOpen = open?.provider === provider && offer !== undefined && canAlso(offer) !== undefined;
    const { above, sent, below }: Drawn = isOpen ? list(provider, k, offer, open?.choice ?? FIRST_CHOICE) : { above: [], sent: "", below: summary(provider, k, offer) };
    const problem = failed?.provider === provider ? [h("p", { className: "error", attrs: { role: "alert", "data-note": "one-key-failed" }, text: failed.text })] : [];
    box.hidden = below.length + problem.length === 0;
    box.dataset["open"] = String(isOpen);
    const said = box.querySelector('[data-note="sent"]') ?? h("p", { className: "hint ok-sent", attrs: { "data-note": "sent", role: "status" } });
    for (const n of [...box.childNodes]) if (n !== said) n.remove();
    if (said.parentNode !== box) box.append(said);
    said.before(...above);
    if (said.textContent !== sent) said.textContent = sent;
    said.after(...below, ...problem);
  }

  return {
    draw(next, provider, onBrowse) {
      view = next;
      browse = onBrowse;
      const box = h("div", { className: "sv-wide ok-box", attrs: { "data-one-key": provider } });
      boxes.set(provider, box);
      fill(provider, box);
      return box;
    },
    refresh: () => background(services.refresh(), "settings/one-key"),
    recheck: () => background(models.refresh(), "settings/one-key"),
    destroy() {
      models.destroy();
      services.destroy();
    },
  };
}
