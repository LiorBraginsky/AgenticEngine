import { voiceMode } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, controlOf, dropdown, hasOpenList, icon, tooltip, type IconName } from "../ui/index.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { field, h, heading, keeper, put, setting, yesNo } from "./dom.js";
import { change, type ListChange } from "./my-models.js";
import { consentFor, doesNow, FIRST_CHOICE, isAsApplied, missingNow, partRows, partsOn, putBack, touchedBy, type Choice, type Known, type Offer, type Part, type PartRow, type Touched } from "./one-key.js";
import { applyService, movesOf, named, offerOf, partsOf, VOICE_SETUP } from "./service-offer.js";
import type { EngineSettings, SettingsView, VoiceModelsView } from "./types.js";
import { loadControl, type LoadScreen } from "./voice/load-control.js";
import { createVoiceModels } from "./voice/models-store.js";
import { createServices } from "./voice/services-store.js";
import { isInUse, whatStops } from "./voice/what-stops.js";

const CHANGED_ELSEWHERE = "These settings changed meanwhile. Look at the list again.";
const JOB_ICONS: Readonly<Record<string, IconName>> = { thinks: "brain", listens: "mic", speaks: "wave", remembers: "book" };
const USED_ICON = 16;

export type BrowseModels = (kind: "stt" | "tts", from?: string) => void;

export interface OneKeyDeps {
  api: SettingsApiDeps;
  onSaved(): Promise<void>;
  onModels(view: VoiceModelsView): void;
  onChange?(): void;
}

export interface OneKey {
  draw(view: SettingsView, provider: string, browse?: BrowseModels): HTMLElement;
  known(view: SettingsView): Known;
  readonly loads: LoadScreen;
  hasServices(): boolean;
  choiceFor(provider: string): Choice | undefined;
  refresh(): void;
  recheck(): void;
  destroy(): void;
}

const noneOf = ({ can }: Offer): Choice => ({ ...FIRST_CHOICE, on: Object.fromEntries([...can].map((part) => [part, false])) });

export function createOneKey({ api, onSaved, onModels, onChange }: OneKeyDeps): OneKey {
  const box = setting("services", h("section", { className: "card" }));
  const said = h("p", { className: "hint", attrs: { "data-note": "sent", role: "status" } });
  const rows = h("div", { attrs: { role: "group" } });
  const once = keeper();
  const applied = new Map<string, Touched[]>();
  let view: SettingsView | undefined;
  let provider = "";
  let browse: BrowseModels | undefined;
  let choice: Choice = FIRST_CHOICE;
  let failed: string | undefined;
  let busy = false;
  let seen = "";
  let isLate = false;
  let isSettled = false;

  const models = createVoiceModels({ api, onChange: () => { onStores(); } });
  const services = createServices({ api, onChange: () => { onStores(); }, onVoices: () => undefined });
  const loads: LoadScreen = { models, island: (_read, draw) => draw(), stops: (ids) => (view === undefined ? "" : whatStops(view.settings.voice, ids)), isInUse: (id) => view !== undefined && isInUse(view.settings.voice, models.view(), id) };

  function onStores(): void {
    const heard = models.view();
    if (heard !== null) onModels(heard);
    const now = JSON.stringify([services.list(), { ...heard, speech: undefined }, [...models.asked()], heard?.models.map((m) => models.failed(m.id))]);
    if (now === seen) return;
    seen = now;
    redraw();
    onChange?.();
  }

  function focusOn(...names: string[]): void {
    const all = [...box.querySelectorAll<HTMLElement>("[name]")];
    names.map((name) => all.find((n) => n.getAttribute("name") === name)).find((n) => n !== undefined)?.focus({ preventScroll: true });
  }

  function redraw(): void {
    if (hasOpenList(box)) {
      isLate = true;
      return;
    }
    const active = controlOf(document.activeElement);
    const name = box.contains(active) ? active?.getAttribute("name") : undefined;
    fill();
    if (name) focusOn(name);
  }

  function catchUp(): void {
    if (!isLate) return;
    isLate = false;
    redraw();
  }

  function run(at: string, edit: (next: EngineSettings, latest: SettingsView) => string | undefined, done: (saved: SettingsView, lostReply: Touched[] | undefined) => void, focus: string[]): void {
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
      } else if (r.kind === "failed" && at === provider) failed = `Not saved. ${r.text}`;
      await onSaved();
    };
    background(change(api, tracked).then(finish).finally(() => {
      busy = false;
      const isLost = document.activeElement === document.body || document.activeElement === null || box.contains(document.activeElement);
      redraw();
      if (isLost && at === provider) focusOn(...(failed === undefined ? focus : ["one-key-apply", "one-key-back"]));
    }), "settings/one-key");
  }

  function fetchMissing(k: Known): void {
    const wanted = missingNow(k, { uses: new Set(["listens", "speaks"]) }).flatMap((m) => [...m.ids, ...m.helpers]);
    const { canDownload, states } = models.view() ?? {};
    const ids = [...new Set(wanted)].filter((id) => ["missing", "failed"].includes(states?.[id]?.state ?? ""));
    if (canDownload === true && ids.length > 0) background(models.download(ids), "settings/one-key");
  }

  function apply(at: string, shown: SettingsView, wanted: Choice): void {
    let before = shown.settings;
    run(at, (next, latest) => {
      if (touchedBy(shown.settings, latest.settings).length > 0) return CHANGED_ELSEWHERE;
      before = latest.settings;
      return applyService(next, known(latest), at, wanted);
    }, (saved, lostReply) => {
      const k = known(saved);
      const offer = offerOf(k, at);
      applied.set(at, lostReply ?? touchedBy(before, saved.settings));
      if (at === provider && offer !== undefined) choice = noneOf(offer);
      if (applied.get(at)?.some((t) => t.field === "mode" || t.field === "cloud") === true) fetchMissing(k);
    }, ["one-key-back", "one-key-apply"]);
  }

  function undo(at: string, touched: readonly Touched[]): void {
    run(at, (next, latest) => (isAsApplied(latest.settings, touched) ? void putBack(next, touched) : CHANGED_ELSEWHERE), () => {
      applied.delete(at);
      if (at === provider) choice = FIRST_CHOICE;
    }, ["one-key-apply"]);
  }

  const known = (v: SettingsView): Known => ({ view: v, services: named(v, services.list()), models: models.view() });

  function choose(next: Choice): void {
    choice = next;
    failed = undefined;
    redraw();
  }

  function pickInto({ id, isUnder }: PartRow, value: string): Choice {
    return isUnder === true ? { ...choice, languages: { ...choice.languages, [id]: value } } : { ...choice, standIn: { ...choice.standIn, [id]: value } };
  }

  function controlFor(row: PartRow, offer: Offer): HTMLElement {
    const { id, title, pick, isOn } = row;
    if (pick !== undefined) {
      return dropdown({
        ...(browse === undefined ? {} : { action: { label: "Browse more models", onSelect: () => browse?.(id === "listens" ? "stt" : "tts") } }),
        label: row.isUnder === true ? `Speaks ${title}` : title, name: `one-key ${id}`, value: pick.value, groups: [{ options: pick.options }], disabled: busy,
        onChange: (value) => choose(pickInto(row, value)), onClose: () => queueMicrotask(catchUp),
      }).el;
    }
    if (isOn !== undefined) {
      const flip = yesNo(`one-key ${id}`, isOn, (on) => choose({ ...choice, on: { ...choice.on, [id]: on } }));
      flip.disabled = busy;
      return flip;
    }
    const isUsed = [...offer.uses].some((part) => part === id);
    return h("span", { className: "sp-used", attrs: isUsed ? {} : { hidden: "" } }, [isUsed ? icon("check", USED_ICON) : null]);
  }

  const rowOf = (row: PartRow, offer: Offer): HTMLElement =>
    once(`row ${row.id}`, [provider, row, [...offer.uses], busy, browse !== undefined], () => makeRow(row, offer));

  function makeRow(row: PartRow, offer: Offer): HTMLElement {
    const title = [...offer.uses].some((part) => part === row.id) ? "Now" : row.isOn === undefined && row.pick === undefined ? "Why" : "What changes";
    const control = controlFor(row, offer);
    const el = field(row.title, control, row.short, false, row.line === row.short ? [] : [{ title, text: row.line }]);
    if (row.now !== undefined) control.before(h("span", { className: "sp-now", text: row.now }));
    const job = JOB_ICONS[row.id];
    el.dataset["part"] = row.id;
    el.classList.add("sp-row");
    el.prepend(h("span", { className: "sp-lead" }, [job === undefined ? null : icon(job, 20)]));
    return el;
  }

  function changes(k: Known): HTMLElement | null {
    const points = movesOf(k, provider, choice);
    if (points.length === 0) return null;
    const isEasyOff = voiceMode(k.view.settings.voice) === "easy" && points.some((p) => p.title === VOICE_SETUP);
    const line = h("span", { className: "hint", text: isEasyOff ? "This turns Easy off" : "Other settings change too" });
    return once("moves", [line.textContent, points], () => h("div", { className: "sp-moves", attrs: { "data-note": "moves", "data-tip-row": "" } }, [tooltip(line, { about: "what will change", points })]));
  }

  function saying(k: Known, offer: Offer, hasBack: boolean): string {
    if (partsOn(k.view, offer, choice).length > 0 || (offer.uses.size === 0 && offer.can.size > 0)) return consentFor(k, offer, choice).sent;
    return hasBack ? doesNow(k.view, offer) : "";
  }

  function fill(): void {
    if (view === undefined) return;
    const k = known(view);
    const offer = isSettled ? offerOf(k, provider) : undefined;
    const touched = applied.get(provider) ?? [];
    const back = isAsApplied(k.view.settings, touched) ? button("Put back what I had", { disabled: busy, onClick: () => undo(provider, touched), attrs: { name: "one-key-back" } }) : null;
    const { label } = offer?.service ?? { label: "" };
    const count = offer === undefined ? 0 : partsOn(k.view, offer, choice).length;
    const now = view;
    const use = count === 0 ? null : button(count === 1 ? `Use ${label} for this` : `Use ${label} for these ${count}`, { kind: "primary", disabled: busy, onClick: () => apply(provider, now, choice), attrs: { name: "one-key-apply" } });
    const text = offer === undefined ? "" : saying(k, offer, back !== null);
    const shown = offer === undefined ? [] : partsOf(offer);
    const isShown = ({ id, isUnder }: PartRow): boolean => isUnder === true || shown.some((part: Part) => part === id);
    const title = `What ${label} does for you`;
    rows.setAttribute("aria-label", title);
    put(rows, offer === undefined ? [] : partRows(k, offer, choice).filter(isShown).map((row) => rowOf(row, offer)));
    const above = offer === undefined ? [] : [
      once("title", title, () => heading(title)),
      rows,
      count === 0 ? null : changes(k),
    ];
    const problem = failed === undefined ? null : h("p", { className: "error", attrs: { role: "alert", "data-note": "one-key-failed" }, text: failed });
    const missing = offer === undefined ? [] : missingNow(k, offer).map((m) => h("div", { className: "field", attrs: { "data-missing": m.key } }, [h("p", { className: "hint field-text", text: m.text }), loadControl(loads, { ...m, look: "row" })]));
    const row = said.parentElement ?? h("div", { className: "sp-apply" }, [said]);
    put(box, [...above, row, problem, ...missing].filter((n) => n !== null));
    for (const n of [...row.childNodes]) if (n !== said) n.remove();
    said.before(...[use, back].filter((b) => b !== null));
    if (said.textContent !== text) said.textContent = text;
    row.hidden = use === null && back === null && text === "";
    box.hidden = offer === undefined && back === null && failed === undefined;
  }

  return {
    draw(next, at, onBrowse) {
      view = next;
      browse = onBrowse;
      if (at !== provider) {
        provider = at;
        choice = FIRST_CHOICE;
        failed = undefined;
        box.dataset["oneKey"] = at;
        fill();
      } else redraw();
      return box;
    },
    known,
    loads,
    hasServices: () => services.loaded(),
    choiceFor: (at) => (at === provider ? choice : undefined),
    refresh: () => background(services.refresh().finally(() => {
      if (isSettled) return;
      isSettled = true;
      redraw();
      onChange?.();
    }), "settings/one-key"),
    recheck: () => background(models.refresh(), "settings/one-key"),
    destroy() {
      models.destroy();
      services.destroy();
    },
  };
}
