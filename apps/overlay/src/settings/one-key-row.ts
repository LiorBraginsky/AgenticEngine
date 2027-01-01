import { background } from "../lifecycle/background.js";
import { button, controlOf, dropdown, hasOpenList, icon, type IconName } from "../ui/index.js";
import type { TroubleOf } from "./answers-now.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { field, h, heading, keeper, put, setting, yesNo } from "./dom.js";
import { BY_SERVICE, easyNote, HERE, jobRows, saidAfter, type JobRow } from "./job-rows.js";
import { downloadsFor, pressJob, sawOff, seeView, thinksInstead, type Context, type Earlier, type JobPress } from "./job-switch.js";
import { change, type ListChange } from "./my-models.js";
import { isAsApplied, labelOf, missingNow, PARTS, putBack, touchedBy, type Known, type Offer, type Part, type Touched } from "./one-key.js";
import { named, offerOf, partsOf, payerLine } from "./service-offer.js";
import type { EngineSettings, SettingsView, VoiceLanguage, VoiceModelsView } from "./types.js";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { speakHere, tableLanguages } from "./voice/choices.js";
import { loadControl, type LoadScreen } from "./voice/load-control.js";
import { createVoiceModels } from "./voice/models-store.js";
import { createServices } from "./voice/services-store.js";
import { isInUse, whatStops } from "./voice/what-stops.js";

const CHANGED_ELSEWHERE = "These settings changed meanwhile. Look at the list again.";
const JOB_ICONS: Readonly<Record<string, IconName>> = { thinks: "brain", listens: "mic", speaks: "wave", remembers: "book" };
const USED_ICON = 16;
const FRESH_MS = 6000;
const UNDO = "one-key-back";
const isVoicePart = (part: Part): boolean => part === "listens" || part === "speaks";

export type BrowseModels = (kind: "stt" | "tts", from?: string) => void;

export interface OneKeyDeps {
  api: SettingsApiDeps;
  onSaved(): Promise<void>;
  onModels(view: VoiceModelsView): void;
  openThinks(): void;
  troubleOf: TroubleOf;
  onChange?(): void;
}

export interface OneKey {
  draw(view: SettingsView, provider: string, browse?: BrowseModels): HTMLElement;
  known(view: SettingsView): Known;
  readonly loads: LoadScreen;
  hasServices(): boolean;
  refresh(): void;
  recheck(): void;
  destroy(): void;
}

interface Applied {
  touched: Touched[];
  said: string;
  part: Part;
  press?: JobPress;
}

interface Waiting {
  at: string;
  press: JobPress;
}

interface Edit {
  at: string;
  part: Part;
  focus: readonly string[];
  change(next: EngineSettings, latest: SettingsView): string | undefined;
  done(saved: SettingsView, before: EngineSettings, lostReply: Touched[] | undefined): void;
}

export function createOneKey({ api, onSaved, onModels, openThinks, troubleOf, onChange }: OneKeyDeps): OneKey {
  const box = setting("services", h("section", { className: "card" }));
  const said = h("p", { className: "hint", attrs: { "data-note": "said", role: "status" } });
  const list = h("div", { attrs: { role: "group" } });
  const once = keeper();
  const applied = new Map<string, Applied>();
  const earlier: Earlier = {};
  const waiting: Waiting[] = [];
  const failed = new Map<string, string>();
  let view: SettingsView | undefined;
  let provider = "";
  let browse: BrowseModels | undefined;
  let undone = "";
  let running: Waiting | undefined;
  let busy = false;
  let fresh: ReturnType<typeof setTimeout> | undefined;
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

  function see(next: SettingsView): void {
    if (view !== undefined) seeView(earlier, view, next);
    view = next;
  }

  function keepInSight(): void {
    clearTimeout(fresh);
    said.parentElement?.classList.add("is-fresh");
    fresh = setTimeout(() => said.parentElement?.classList.remove("is-fresh"), FRESH_MS);
  }

  function uncover(pressed: string | undefined): void {
    const row = [...list.querySelectorAll<HTMLElement>("[name]")].find((n) => n.getAttribute("name") === pressed)?.closest(".sp-row");
    for (const el of [[...box.querySelectorAll("[data-missing]")].at(-1), row]) el?.scrollIntoView({ block: "nearest" });
  }

  async function saveEdit({ at, part, change: edit, done, focus }: Edit): Promise<void> {
    const shown = view;
    if (shown === undefined) return;
    busy = true;
    failed.delete(`${at} ${part}`);
    redraw();
    let wanted: Touched[] = [];
    let isSaved = false;
    let before = shown.settings;
    const tracked = (next: EngineSettings, latest: SettingsView): string | undefined => {
      before = latest.settings;
      const refused = touchedBy(shown.settings, latest.settings).length > 0 ? CHANGED_ELSEWHERE : edit(next, latest);
      wanted = refused === undefined ? touchedBy(latest.settings, next) : [];
      return refused;
    };
    const savedAnyway = async (): Promise<SettingsView | undefined> => {
      const now = wanted.length === 0 ? undefined : await loadSettings(api);
      return now?.kind === "ok" && isAsApplied(now.view.settings, wanted) ? now.view : undefined;
    };
    try {
      const r: ListChange = await change(api, tracked);
      const saved = r.kind === "ok" ? r.view : await savedAnyway();
      if (saved !== undefined) {
        isSaved = true;
        see(saved);
        done(saved, before, r.kind === "ok" ? undefined : wanted);
        if (at === provider) keepInSight();
      } else if (r.kind === "failed") failed.set(`${at} ${part}`, `Not saved. ${r.text}`);
      running = undefined;
      redraw();
      await onSaved();
    } finally {
      running = undefined;
      busy = false;
      const isLost = document.activeElement === document.body || document.activeElement === null;
      redraw();
      if (isLost && at === provider) focusOn(...focus);
      if (isSaved && at === provider) uncover(focus[0]);
      next();
    }
  }

  function next(): void {
    if (busy || view === undefined) return;
    running = waiting.shift();
    if (running === undefined) return;
    const { at, press } = running;
    if (offerOf(known(view), at)?.uses.has(press.part) === press.on) {
      running = undefined;
      failed.delete(`${at} ${press.part}`);
      redraw();
      return next();
    }
    background(saveEdit({
      at, part: press.part, focus: [`one-key ${press.part}`, UNDO],
      change: (settings, latest) => pressJob(settings, known(latest), at, press, contextOf(at)),
      done: (saved, before, lostReply) => {
        if (!press.on) sawOff(earlier, saved, press.part, before);
        remember(at, press.part, saved, before, lostReply, press);
      },
    }), "settings/one-key");
  }

  function remember(at: string, part: Part, saved: SettingsView, before: EngineSettings, lostReply: Touched[] | undefined, press?: JobPress, said?: string): void {
    const k = known(saved);
    const offer = offerOf(k, at);
    applied.set(at, { part, touched: lostReply ?? touchedBy(before, saved.settings), said: said ?? (offer === undefined || press === undefined ? "" : saidAfter(k, offer, part, press.on)), ...(press === undefined ? {} : { press }) });
    if (!isVoicePart(part) || models.view()?.canDownload !== true) return;
    const { ids, helpers } = downloadsFor(k, before.voice, saved.settings.voice, part);
    if (ids.length + helpers.length > 0) background(models.download([...ids, ...helpers]), "settings/one-key");
  }

  function contextOf(at: string): Context {
    const last = applied.get(at);
    return { earlier, troubleOf, last: last?.press === undefined ? undefined : { press: last.press, touched: last.touched } };
  }

  function flip(part: Part, on: boolean): void {
    if (view === undefined) return;
    if (part === "thinks" && !on && thinksInstead(view, provider, contextOf(provider)) === undefined) {
      redraw();
      openThinks();
      return;
    }
    undone = "";
    if (!busy) failed.clear();
    const isSame = (w: Waiting | undefined): w is Waiting => w?.at === provider && w.press.part === part;
    for (const w of waiting.filter(isSame)) waiting.splice(waiting.indexOf(w), 1);
    if (!isSame(running) || running.press.on !== on) waiting.push({ at: provider, press: { part, on } });
    redraw();
    next();
  }

  function speakIn(l: VoiceLanguage, value: string): void {
    if (busy) return;
    undone = "";
    const model = value === BY_SERVICE ? null : value.slice(HERE.length);
    const at = provider;
    background(saveEdit({
      at, part: "speaks", focus: [`one-key ${l}`],
      change: (settings) => void speakHere(settings.voice, l, model),
      done: (saved, before, lostReply) => {
        const by = model === null ? offerOf(known(saved), at)?.service.label : labelOf(saved, model);
        remember(at, "speaks", saved, before, lostReply, undefined, `${by ?? ""} speaks ${LANGUAGE_PACKS[l].english} ${saved.settings.voice.enabled ? "now" : "when Voice is on"}.`);
      },
    }), "settings/one-key");
  }

  function undo(at: string, { touched, part }: Applied): void {
    if (busy) return;
    background(saveEdit({
      at, part, focus: [`one-key ${part}`, ...PARTS.map((p) => `one-key ${p}`)],
      change: (settings, latest) => (isAsApplied(latest.settings, touched) ? void putBack(settings, touched) : CHANGED_ELSEWHERE),
      done: () => {
        applied.delete(at);
        if (at === provider) undone = "Undone.";
      },
    }), "settings/one-key");
  }

  const known = (v: SettingsView): Known => ({ view: v, services: named(v, services.list()), models: models.view() });

  const wantedOf = (part: Part): boolean | undefined => [running, ...waiting].findLast((w) => w?.at === provider && w.press.part === part)?.press.on;

  function controlFor(row: JobRow): HTMLElement {
    const { id, title, pick, isOn } = row;
    if (pick !== undefined) {
      return dropdown({
        ...(browse === undefined ? {} : { action: { label: "Browse more models", onSelect: () => browse?.("tts") } }),
        label: `Speaks ${title}`, name: `one-key ${id}`, value: pick.value, groups: [{ options: pick.options }], disabled: busy,
        onChange: (value) => { const l = view === undefined ? undefined : tableLanguages(view.settings.voice).find((x) => x === id); if (l !== undefined) speakIn(l, value); }, onClose: () => queueMicrotask(catchUp),
      }).el;
    }
    const part = PARTS.find((p) => p === id);
    if (isOn !== undefined && part !== undefined) {
      const wanted = wantedOf(part);
      const control = yesNo(`one-key ${id}`, wanted ?? isOn, (on) => flip(part, on));
      if (wanted !== undefined) control.setAttribute("aria-busy", "true");
      return control;
    }
    return h("span", { className: "sp-used", attrs: row.isUsed ? {} : { hidden: "" } }, [row.isUsed ? icon("check", USED_ICON) : null]);
  }

  function rowOf(row: JobRow): HTMLElement {
    const part = PARTS.find((p) => p === row.id);
    const wanted = part === undefined ? undefined : wantedOf(part);
    const why = failed.get(`${provider} ${row.id}`);
    const el = once(`row ${row.id}`, [provider, row, wanted, why, row.pick !== undefined && busy, browse !== undefined], () => makeRow(row, wanted, why));
    const flip = el.querySelector<HTMLInputElement>('[role="switch"]');
    if (flip !== null) flip.checked = wanted ?? row.isOn === true;
    return el;
  }

  function makeRow(row: JobRow, wanted: boolean | undefined, why: string | undefined): HTMLElement {
    const control = controlFor(row);
    const el = field(row.title, control, row.short, false, row.facts);
    if (row.aside !== undefined && wanted === undefined) control.before(h("span", { className: row.isOn === true ? "sp-now is-next" : "sp-now", text: row.aside }));
    if (why !== undefined) el.querySelector(".field-text")?.append(h("span", { className: "error", attrs: { role: "alert", "data-note": "one-key-failed" }, text: why }));
    const job = JOB_ICONS[row.id];
    el.dataset["part"] = row.id;
    el.classList.add("sp-row");
    el.prepend(h("span", { className: "sp-lead" }, [job === undefined ? null : icon(job, 20)]));
    return el;
  }

  function beforePress(k: Known, rows: readonly JobRow[]): HTMLElement[] {
    const lines = [easyNote(k, rows), ...rows.map((r) => r.note ?? "")].filter((t) => t !== "");
    return lines.map((text) => h("p", { className: "hint sp-before", attrs: { "data-note": "in-sight" }, text }));
  }

  function rowsOf(k: Known, offer: Offer): JobRow[] {
    return jobRows(k, offer, partsOf(offer), (press) => {
      const after = structuredClone(k.view.settings);
      return pressJob(after, k, provider, press, contextOf(provider)) === undefined ? after : undefined;
    });
  }

  function missingFor(k: Known, offer: Offer, last: Applied | undefined): HTMLElement[] {
    const left = last?.press !== undefined && isVoicePart(last.press.part) ? [last.press.part] : [];
    return missingNow(k, { uses: new Set([...offer.uses, ...left]) }).map((m) => h("div", { className: "field", attrs: { "data-missing": m.key } }, [h("p", { className: "hint field-text", text: m.text }), loadControl(loads, { ...m, look: "row" })]));
  }

  function fill(): void {
    if (view === undefined) return;
    const k = known(view);
    const offer = isSettled ? offerOf(k, provider) : undefined;
    const found = applied.get(provider);
    const last = found !== undefined && isAsApplied(k.view.settings, found.touched) ? found : undefined;
    const isPressed = [running, ...waiting].some((w) => w?.at === provider);
    const back = last === undefined || isPressed ? null : button("Undo", { kind: "plain", tight: true, onClick: () => undo(provider, last), attrs: { name: UNDO } });
    const text = isPressed ? "" : last?.said ?? undone;
    const rows = offer === undefined ? [] : rowsOf(k, offer);
    const isLost = (part: string): boolean => offer === undefined || !rows.some((r) => r.id === part);
    const problems = PARTS.flatMap((p) => { const why = failed.get(`${provider} ${p}`); return why !== undefined && isLost(p) ? [h("p", { className: "error", attrs: { role: "alert", "data-note": "one-key-failed" }, text: why })] : []; });
    const title = `What ${offer?.service.label ?? ""} does for you`;
    list.setAttribute("aria-label", title);
    put(list, rows.map(rowOf));
    const above = offer === undefined ? [] : [
      once("title", title, () => heading(title)),
      list,
      ...missingFor(k, offer, last),
      ...beforePress(k, rows),
      h("p", { className: "hint sp-before", text: payerLine(k.view, provider, offer.service.label) }),
    ];
    const row = said.parentElement ?? h("div", { className: "sp-said" }, [said]);
    put(box, [...above, ...problems, row]);
    for (const n of [...row.childNodes]) if (n !== said) n.remove();
    if (back !== null) said.after(back);
    if (said.textContent !== text) said.textContent = text;
    row.classList.toggle("is-empty", back === null && text === "");
    box.hidden = offer === undefined && back === null && problems.length === 0;
  }

  return {
    draw(next, at, onBrowse) {
      see(next);
      browse = onBrowse;
      if (at !== provider) {
        provider = at;
        undone = "";
        failed.clear();
        box.dataset["oneKey"] = at;
        fill();
      } else redraw();
      return box;
    },
    known,
    loads,
    hasServices: () => services.loaded(),
    refresh() {
      undone = "";
      background(services.refresh().finally(() => {
        if (isSettled) return;
        isSettled = true;
        redraw();
        onChange?.();
      }), "settings/one-key");
    },
    recheck: () => background(models.refresh(), "settings/one-key"),
    destroy() {
      clearTimeout(fresh);
      models.destroy();
      services.destroy();
    },
  };
}
