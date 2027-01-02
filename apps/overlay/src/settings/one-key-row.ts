import { background } from "../lifecycle/background.js";
import { button, controlOf, dropdown, hasOpenList, icon, pressRow, pressWith, tooltip, type IconName } from "../ui/index.js";
import type { TroubleOf } from "./answers-now.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { field, h, heading, keeper, put, setting, yesNo } from "./dom.js";
import { BY_SERVICE, easyNote, HERE, isVoicePart, jobRows, saidAfter, saidAfterSet, type JobRow } from "./job-rows.js";
import { downloadsFor, giveJobs, pressJob, sawOff, seeView, takenBack, thinksInstead, undoOf, type Context, type Earlier } from "./job-switch.js";
import { change, type ListChange } from "./my-models.js";
import { isAsApplied, labelOf, missingNow, PARTS, putBack, touchedBy, type Known, type Offer, type Part, type Touched } from "./one-key.js";
import { afterLeaving, leaving, type Leave } from "./leave-service.js";
import { aboutBack, saidBack, wayBack, withStep, type Step, type WayBack } from "./put-back.js";
import { serviceAt } from "./model-service.js";
import { notesBefore, readySets, type ReadySet } from "./ready-sets.js";
import { ignoreSecondPress } from "./second-press.js";
import { named, offerOf, partsOf, payerLine } from "./service-offer.js";
import type { EngineSettings, SettingsView, VoiceLanguage, VoiceModelsView } from "./types.js";
import { isFocusLost, undoNotice, type Shown, type Tell } from "./undo-notice.js";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { speakHere, tableLanguages } from "./voice/choices.js";
import { loadControl, type LoadScreen } from "./voice/load-control.js";
import { createVoiceModels } from "./voice/models-store.js";
import { createServices } from "./voice/services-store.js";
import { isInUse, whatStops } from "./voice/what-stops.js";

const CHANGED_ELSEWHERE = "These settings changed meanwhile. Look at the list again.";
const JOB_ICONS: Readonly<Record<string, IconName>> = { thinks: "brain", listens: "mic", speaks: "wave", remembers: "book" };
const USED_ICON = 16;
const SETS = ["set voice", "set all", "set think"] as const;
const PUT_BACK = "one-key-put-back";
const BACK = "back";
const JOBS = PARTS.map((p) => `one-key ${p}`);
const STOP = "stop";
const RELEASE = "release";

export type BrowseModels = (kind: "stt" | "tts", from?: string) => void;

export interface OneKeyDeps {
  api: SettingsApiDeps;
  onSaved(): Promise<void>;
  onModels(view: VoiceModelsView): void;
  openThinks(): void;
  openSpeaks(): void;
  troubleOf: TroubleOf;
  tell: Tell;
  onChange?(): void;
}

export interface OneKey {
  draw(view: SettingsView, provider: string, browse?: BrowseModels): HTMLElement;
  leaving(view: SettingsView, provider: string, isForGood: boolean): Leave;
  stop(provider: string): void;
  release(provider: string, seen: SettingsView, remove: (way: Leave) => Promise<boolean>): Promise<string | undefined>;
  ask(provider: string): void;
  endAsk(): void;
  left(): void;
  known(view: SettingsView): Known;
  readonly loads: LoadScreen;
  hasServices(): boolean;
  reload(): Promise<void>;
  refresh(): void;
  recheck(): void;
  destroy(): void;
}

type SetRow = (typeof SETS)[number];

interface Applied {
  touched: Touched[];
  said: string;
  parts: readonly Part[];
  on?: boolean;
}

interface Waiting {
  at: string;
  parts: readonly Part[];
  on: boolean;
  set?: SetRow;
  leave?: () => Promise<void>;
}

interface Edit {
  at: string;
  row: Part | SetRow | typeof BACK | typeof STOP | typeof RELEASE;
  focus: readonly string[];
  seen?: EngineSettings;
  change(next: EngineSettings, latest: SettingsView): string | undefined;
  done(saved: SettingsView, before: EngineSettings, lostReply: Touched[] | undefined): void;
  then?(): Promise<void>;
}

function setRowOf(id: string, row: HTMLButtonElement, about: HTMLElement): HTMLElement {
  const el = pressWith(row, [about], "sp-set");
  Object.assign(el.dataset, { set: id, tipRow: "" });
  return el;
}

const isSetRow = (row: Edit["row"]): row is SetRow => SETS.some((s) => s === row);

export function createOneKey({ api, onSaved, onModels, openThinks, openSpeaks, troubleOf, tell, onChange }: OneKeyDeps): OneKey {
  const box = setting("services", h("section", { className: "card" }));
  const notice = undoNotice(tell);
  const list = h("div", { attrs: { role: "group", tabindex: "-1" } });
  const once = keeper();
  const applied = new Map<string, Applied>();
  const steps = new Map<string, Step[]>();
  const earlier: Earlier = {};
  const waiting: Waiting[] = [];
  const failed = new Map<string, string>();
  let view: SettingsView | undefined;
  let provider = "";
  let browse: BrowseModels | undefined;
  let fresh: { of: object; said: string } | undefined;
  let pressedAt: string | undefined;
  let asked: string | undefined;
  let running: Waiting | undefined;
  let busy = false;
  let width = 0;
  let seen = "";
  let isLate = false;
  let isSettled = false;

  const models = createVoiceModels({ api, onChange: () => { onStores(); } });
  const services = createServices({ api, onChange: () => { onStores(); }, onVoices: () => undefined });
  const loads: LoadScreen = { models, island: (_read, draw) => draw(), stops: (ids) => (view === undefined ? "" : whatStops(view.settings.voice, ids)), isInUse: (id) => view !== undefined && isInUse(view.settings.voice, models.view(), id) };

  const secondPress = ignoreSecondPress(box);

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

  async function saveEdit({ at, row, change: edit, done, then, focus, seen = view?.settings }: Edit): Promise<string | undefined> {
    if (seen === undefined) return CHANGED_ELSEWHERE;
    let why: string | undefined;
    busy = true;
    failed.delete(`${at} ${row}`);
    redraw();
    let wanted: Touched[] = [];
    let before = seen;
    const tracked = (next: EngineSettings, latest: SettingsView): string | undefined => {
      before = latest.settings;
      const refused = touchedBy(seen, latest.settings).length > 0 ? CHANGED_ELSEWHERE : edit(next, latest);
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
        see(saved);
        steps.set(at, withStep(steps.get(at) ?? [], before, r.kind === "ok" ? touchedBy(before, saved.settings) : wanted));
        done(saved, before, r.kind === "ok" ? undefined : wanted);
        await then?.();
      } else if (r.kind === "failed") {
        why = r.text;
        failed.set(`${at} ${row}`, `Not saved. ${why}`);
      }
      running = undefined;
      redraw();
      await onSaved();
    } finally {
      running = undefined;
      busy = false;
      const isLost = isFocusLost();
      redraw();
      if (isLost && at === provider && isSetRow(row)) list.focus({ preventScroll: true });
      else if (isLost && at === provider) focusOn(...focus);
      next();
    }
    return why;
  }

  function next(): void {
    if (busy || view === undefined) return;
    running = waiting.shift();
    if (running === undefined) return;
    const { at, parts, on, set, leave } = running;
    if (leave !== undefined) return background(leave(), "settings/one-key");
    const [first] = parts;
    const uses = offerOf(known(view), at)?.uses;
    if (first === undefined || (uses !== undefined && parts.every((p) => uses.has(p) === on))) {
      running = undefined;
      failed.delete(`${at} ${set ?? first}`);
      if (set !== undefined) closeSets(at);
      redraw();
      return next();
    }
    background(saveEdit({
      at, row: set ?? first, focus: set !== undefined ? [] : [`one-key ${first}`],
      change: (settings, latest) => (set !== undefined ? giveJobs(settings, known(latest), at, parts, contextOf(at)) : pressJob(settings, known(latest), at, { part: first, on }, contextOf(at))),
      done: (saved, before, lostReply) => {
        if (!on) sawOff(earlier, saved, first, before);
        if (set !== undefined) closeSets(at);
        const k = known(saved);
        const offer = offerOf(k, at);
        remember(at, { parts, on, said: offer === undefined ? "" : set !== undefined ? saidAfterSet(k, offer, parts) : saidAfter(k, offer, first, on) }, saved, before, lostReply);
      },
    }), "settings/one-key");
  }

  function remember(at: string, what: Omit<Applied, "touched">, saved: SettingsView, before: EngineSettings, lostReply: Touched[] | undefined): void {
    const now = { ...what, touched: lostReply ?? touchedBy(before, saved.settings) };
    applied.set(at, now);
    if (at === pressedAt) fresh = { of: now, said: now.said };
    download(what.parts, saved, before);
  }

  function download(parts: readonly Part[], saved: SettingsView, before: EngineSettings): void {
    if (models.view()?.canDownload !== true) return;
    const loads = parts.filter(isVoicePart).map((part) => downloadsFor(known(saved), before.voice, saved.settings.voice, part));
    const wanted = new Set(loads.flatMap(({ ids, helpers }) => [...ids, ...helpers]));
    if (wanted.size > 0) background(models.download([...wanted]), "settings/one-key");
  }

  const wayOut = (v: SettingsView, at: string, isForGood: boolean): Leave => leaving(known(v), at, contextOf(at), isForGood);

  function stop(at: string): void {
    if (busy || view === undefined) return;
    if (wayOut(view, at, false).isAnswerless) return openThinks();
    pressedAt = provider;
    failed.clear();
    let way: Leave | undefined;
    let was: Known | undefined;
    background(saveEdit({
      at, row: STOP, focus: JOBS,
      change: (settings, latest) => {
        [way, was] = [wayOut(latest, at, false), known(latest)];
        return way.isAnswerless ? CHANGED_ELSEWHERE : void Object.assign(settings, way.next);
      },
      done: (saved, before, lostReply) => {
        if (way === undefined || was === undefined) return;
        for (const part of way.moved) sawOff(earlier, saved, part, before);
        const { name } = serviceAt(saved, at);
        remember(at, { parts: way.moved, on: false, said: `${way.stuck.length > 0 ? "" : `${name} is not used now. `}${afterLeaving(was, way, true)}`.trim() }, saved, before, lostReply);
      },
    }), "settings/one-key");
  }

  function forget(at: string): void {
    applied.delete(at);
    steps.delete(at);
    if (asked === at) asked = undefined;
    fresh = undefined;
  }

  async function saveRelease(at: string, shown: EngineSettings, remove: (way: Leave) => Promise<boolean>): Promise<string | undefined> {
    let way: Leave | undefined;
    const why = await saveEdit({
      at, row: RELEASE, focus: [], seen: shown,
      change: (settings, latest) => {
        way = wayOut(latest, at, true);
        Object.assign(settings, way.next);
        return undefined;
      },
      done: (saved, before) => {
        for (const part of way?.moved ?? []) sawOff(earlier, saved, part, before);
        download(way?.moved ?? [], saved, before);
      },
      then: async () => {
        if (way !== undefined && await remove(way)) forget(at);
        width = 0;
      },
    });
    failed.delete(`${at} ${RELEASE}`);
    return why;
  }

  function release(at: string, shown: SettingsView, remove: (way: Leave) => Promise<boolean>): Promise<string | undefined> {
    for (const w of waiting.filter((x) => x.at === at)) waiting.splice(waiting.indexOf(w), 1);
    see(shown);
    return new Promise((resolve, reject) => {
      waiting.push({ at, parts: [], on: false, leave: () => saveRelease(at, shown.settings, remove).then(resolve, reject) });
      redraw();
      next();
    });
  }

  function closeSets(at: string): void {
    if (asked !== at) return;
    asked = undefined;
    secondPress.moved();
  }

  function contextOf(at: string): Context {
    const last = applied.get(at);
    const [part, ...more] = last?.parts ?? [];
    return { earlier, troubleOf, last: last?.on === undefined || part === undefined || more.length > 0 ? undefined : { press: { part, on: last.on }, touched: last.touched } };
  }

  function flip(part: Part, on: boolean): void {
    if (view === undefined || isLeaving()) return redraw();
    if (part === "thinks" && !on && thinksInstead(view, provider, contextOf(provider)) === undefined) {
      redraw();
      openThinks();
      return;
    }
    pressedAt = provider;
    if (!busy) failed.clear();
    const isSame = (w: Waiting | undefined): w is Waiting => w?.at === provider && w.parts.includes(part);
    for (const w of waiting.filter((x) => isSame(x) && x.set === undefined)) waiting.splice(waiting.indexOf(w), 1);
    if (!isSame(running) || running.on !== on) waiting.push({ at: provider, parts: [part], on });
    redraw();
    next();
  }

  const isLeaving = (): boolean => [running, ...waiting].some((w) => w?.at === provider && w.leave !== undefined);
  const isSaving = (): boolean => [running, ...waiting].some((w) => w?.at === provider);

  function choose({ id, gives }: ReadySet): void {
    if (isSaving()) return;
    pressedAt = provider;
    if (!busy) failed.clear();
    if (id === "none") {
      closeSets(provider);
      redraw();
      list.focus({ preventScroll: true });
      return;
    }
    waiting.push({ at: provider, parts: gives, on: true, set: `set ${id}` });
    redraw();
    next();
  }

  function speakIn(l: VoiceLanguage, value: string): void {
    if (busy) return;
    pressedAt = provider;
    const model = value === BY_SERVICE ? null : value.slice(HERE.length);
    const at = provider;
    background(saveEdit({
      at, row: "speaks", focus: [`one-key ${l}`],
      change: (settings) => void speakHere(settings.voice, l, model),
      done: (saved, before, lostReply) => {
        const by = model === null ? offerOf(known(saved), at)?.service.label : labelOf(saved, model);
        remember(at, { parts: ["speaks"], said: `${by ?? ""} speaks ${LANGUAGE_PACKS[l].english} ${saved.settings.voice.enabled ? "now" : "when Voice is on"}.` }, saved, before, lostReply);
      },
    }), "settings/one-key");
  }

  function undo(at: string, { touched, parts, on }: Applied): void {
    const [first] = parts;
    if (busy) return;
    pressedAt = at;
    background(saveEdit({
      at, row: first ?? BACK, focus: [`one-key ${first ?? ""}`, ...JOBS],
      change: (settings, latest) => (undoOf(known(latest), { parts, touched }) !== undefined ? void putBack(settings, touched) : CHANGED_ELSEWHERE),
      done: (saved, before) => {
        if (on === true) for (const part of parts) sawOff(earlier, saved, part, before);
        applied.delete(at);
        if (at === pressedAt) fresh = { of: {}, said: "Undone" };
      },
    }), "settings/one-key");
  }

  const wayBackNow = (k: Known, at: string): WayBack | undefined => wayBack(k, steps.get(at) ?? [], troubleOf);

  function goBack(at: string): void {
    if (busy) return;
    pressedAt = provider;
    failed.clear();
    let way: WayBack | undefined;
    background(saveEdit({
      at, row: BACK, focus: JOBS,
      change: (settings, latest) => {
        way = wayBackNow(known(latest), at);
        return way === undefined ? CHANGED_ELSEWHERE : void Object.assign(settings, way.next);
      },
      done: (saved, before, lostReply) => {
        if (way === undefined) return;
        const used = offerOf(known({ ...saved, settings: before }), at)?.uses;
        for (const part of way.parts) if (used?.has(part)) sawOff(earlier, saved, part, before);
        remember(at, { parts: way.parts, on: false, said: saidBack(way) }, saved, before, lostReply);
      },
    }), "settings/one-key");
  }

  function backRow(k: Known, last: Applied | undefined): HTMLElement[] {
    const way = wayBackNow(k, provider);
    const undoes = last?.parts.length === 1 ? undoOf(k, last) : undefined;
    if (way === undefined || (undoes !== undefined && touchedBy(undoes, way.next).length === 0)) return [];
    const { short, facts, notes } = aboutBack(k, way);
    return [once("back", [provider, short, facts, busy], () => field("What you had before", button("Put back what I had", { disabled: busy, onClick: () => goBack(provider), attrs: { name: PUT_BACK } }), short, false, facts)), ...notes.map(noteLine)];
  }

  const known = (v: SettingsView): Known => ({ view: v, services: named(v, services.list()), models: models.view() });

  const wantedOf = (part: Part): boolean | undefined => [running, ...waiting].findLast((w) => w?.at === provider && w.parts.includes(part))?.on;

  function controlFor(row: JobRow): HTMLElement {
    const { id, title, pick, isOn } = row;
    if (pick !== undefined) {
      return dropdown({
        ...(browse === undefined ? {} : { action: { label: "Browse more models", onSelect: () => browse?.("tts") } }),
        label: title, name: `one-key ${id}`, value: pick.value, groups: [{ options: pick.options }], disabled: busy,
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
    if (row.isToChoose === true) return button("Choose a voice", { onClick: openSpeaks, attrs: { name: `one-key ${id}` } });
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
    const el = field(row.title, control, why === undefined ? row.short : "Not saved", false, row.facts);
    if (why !== undefined) el.querySelector(".field-text > .hint")?.classList.add("is-bad");
    if (row.aside !== undefined) control.before(h("span", { className: wanted === undefined ? "sp-now" : "sp-now is-waiting", text: row.aside }));
    const job = JOB_ICONS[row.id];
    el.dataset["part"] = row.id;
    el.classList.add("sp-row");
    el.prepend(h("span", { className: "sp-lead" }, [job === undefined ? null : icon(job, 20)]));
    return el;
  }

  const noteLine = (text: string): HTMLElement => h("p", { className: "hint sp-before", attrs: { "data-note": "in-sight" }, text });

  function beforePress(k: Known, rows: readonly JobRow[]): HTMLElement[] {
    const lines = [easyNote(k, rows), ...rows.map((r) => r.note ?? "")].filter((t) => t !== "");
    return lines.map(noteLine);
  }

  function setRow(set: ReadySet): HTMLElement {
    const isWaiting = isSaving();
    const isFailed = failed.has(`${provider} set ${set.id}`);
    const sub = (): HTMLElement => h("span", { className: "sp-set-lines" }, [
      h("span", isFailed ? { className: "is-bad", text: "Not saved" } : { text: set.short }),
      set.first === "" ? null : h("span", { text: set.first }),
    ]);
    return once(`set ${set.id}`, [provider, set, isWaiting, isFailed], () => setRowOf(set.id, pressRow({ title: set.title, sub: sub(), mark: true, look: "bare", onClick: () => choose(set), attrs: { name: `set ${set.id}`, ...(isWaiting ? { "aria-disabled": "true" } : {}) } }), tooltip(h("span"), { about: set.title, points: set.facts })));
  }

  function setsNow(k: Known, offer: Offer): ReadySet[] {
    if (asked !== provider) return [];
    const sets = troubleOf(provider) !== undefined ? [] : readySets(k, provider, offer, (parts) => {
      const after = structuredClone(k.view.settings);
      return giveJobs(after, k, provider, parts, contextOf(provider)) === undefined ? after : undefined;
    });
    if (sets.length === 0) closeSets(provider);
    return sets;
  }

  function rowsOf(k: Known, offer: Offer): JobRow[] {
    return jobRows(k, offer, partsOf(offer), (press) => {
      const after = structuredClone(k.view.settings);
      return pressJob(after, k, provider, press, contextOf(provider)) === undefined ? after : undefined;
    });
  }

  function missingFor(k: Known, offer: Offer, last: Applied | undefined): HTMLElement[] {
    const left = last?.on === undefined ? [] : last.parts.filter(isVoicePart);
    return missingNow(k, { uses: new Set([...offer.uses, ...left]) }).map((m) => h("div", { className: "field", attrs: { "data-missing": m.key } }, [h("p", { className: "hint field-text", text: m.text }), loadControl(loads, { ...m, look: "row" })]));
  }

  function keepHeight(): void {
    const isSameWidth = box.offsetWidth === width;
    width = box.offsetWidth;
    box.style.minHeight = isSameWidth && width > 0 ? `${box.getBoundingClientRect().height}px` : "";
  }

  function shownNow(k: Known, last: Applied | undefined): Shown | undefined {
    if (fresh === undefined) return undefined;
    const { of, said: text } = fresh;
    if (of !== applied.get(provider)) return { of, text };
    if (of !== last) return undefined;
    return { of, text, ...(undoOf(k, last) === undefined ? {} : { undo: () => undo(provider, last) }) };
  }

  function fill(): void {
    if (view === undefined) return;
    keepHeight();
    const k = known(view);
    const offer = isSettled ? offerOf(k, provider) : undefined;
    const found = applied.get(provider);
    const last = found !== undefined && takenBack(k.view.settings, found) !== undefined ? found : undefined;
    const isPressed = isSaving();
    const sets = offer === undefined ? [] : setsNow(k, offer);
    const isAsking = sets.length > 0;
    if (!isPressed) notice(shownNow(k, last));
    const rows = offer === undefined || isAsking ? [] : rowsOf(k, offer);
    const problems = [...SETS, BACK, STOP, ...PARTS].flatMap((p) => { const why = failed.get(`${provider} ${p}`); return why !== undefined ? [once(`problem ${p}`, [provider, why], () => h("p", { className: "error", attrs: { role: "alert", "data-note": "one-key-failed" }, text: why }))] : []; });
    const name = offer?.service.label ?? "";
    const title = isAsking ? `What should ${name} do?` : `What ${name} does for you`;
    list.setAttribute("aria-label", title);
    put(list, isAsking ? sets.map(setRow) : rows.map(rowOf));
    const payer = offer === undefined ? null : h("p", { className: "hint sp-before", text: payerLine(k.view, provider, offer.service.label) });
    if (isAsking) payer?.classList.add("sp-payer");
    const above = offer === undefined ? [] : [once("title", title, () => heading(title)), isAsking ? payer : null, list];
    const wayRow = isAsking || !isSettled ? [] : backRow(k, last);
    const below = offer === undefined ? wayRow : [
      ...wayRow,
      ...missingFor(k, offer, last),
      ...(isAsking ? notesBefore(k, sets).map(noteLine) : beforePress(k, rows)),
      isAsking ? null : payer,
    ];
    put(box, [...above, ...problems, ...below].filter((n) => n !== null));
    box.hidden = offer === undefined && wayRow.length === 0 && problems.length === 0;
  }

  return {
    draw(next, at, onBrowse) {
      see(next);
      browse = onBrowse;
      if (at !== provider) {
        provider = at;
        pressedAt = fresh = undefined;
        failed.clear();
        box.dataset["oneKey"] = at;
        fill();
      } else redraw();
      return box;
    },
    leaving: wayOut,
    stop,
    release,
    ask(at) {
      asked = at;
      secondPress.moved();
    },
    endAsk() { asked = undefined; },
    left() {
      pressedAt = fresh = undefined;
      redraw();
    },
    known,
    loads,
    hasServices: () => services.loaded(),
    reload: () => services.refresh(),
    refresh() {
      background(services.refresh().finally(() => {
        if (isSettled) return;
        isSettled = true;
        redraw();
        onChange?.();
      }), "settings/one-key");
    },
    recheck: () => background(models.refresh(), "settings/one-key"),
    destroy() {
      secondPress.stop();
      models.destroy();
      services.destroy();
    },
  };
}
