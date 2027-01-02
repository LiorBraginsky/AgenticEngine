import { loadSettings, MAX_WRITES, saveSettings, type SettingsApiDeps } from "./api.js";
import { whenNotRecording } from "../hotkeys/recorder.js";
import { render, updateToast } from "./render.js";
import { isInNotice } from "./undo-notice.js";
import { controlOf, hasOpenList } from "../ui/index.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import type { EngineSettings, KeyStatus, SettingsView } from "./types.js";
import type { ConnState, ModelsPages, ProactiveSettingsApi, UiState, VoicePages } from "./ui-types.js";
import { mergeEdits } from "./merge.js";
import { background } from "../lifecycle/background.js";

export const SAVE_DELAY_CHOICE_MS = 0;
export const SAVE_DELAY_TYPING_MS = 600;
export const TOAST_MS = 6000;
export const OFFER_MS = 20_000;
const UNDO_DEPTH = 20;

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface SettingsControllerDeps {
  api: SettingsApiDeps;
  root: HTMLElement;
  copy?: (text: string) => Promise<void>;
  onSaved?: (settings: EngineSettings) => void;
  onDraft?: (draft: EngineSettings) => void;
  onConn?: (state: ConnState) => void;
  timers?: Timers;
  proactive?: ProactiveSettingsApi;
  voice?: VoicePages;
  open?: (page: PageId, item?: PageItem) => void;
  models?: ModelsPages;
  isBusy?: () => boolean;
}

export interface SettingsController {
  leave(): void;
  load(): Promise<void>;
  follow(): Promise<boolean>;
  seeKeys(keys: KeyStatus[]): void;
  draft(): EngineSettings | null;
  revision(): string | undefined;
  connected(): boolean;
  unsaved(): boolean;
  edit(mutate: (draft: EngineSettings) => void): void;
  setHotkeyNotes(notes: UiState["hotkeyNotes"]): void;
  flush(): Promise<void>;
  undo(): boolean;
  tell(from: string, notice: { text: string; undo?: (() => void) | undefined } | null): void;
  forgetUndo(): void;
}

interface UndoEntry {
  before: EngineSettings;
  after: EngineSettings;
}

export function createSettingsController(deps: SettingsControllerDeps): SettingsController {
  const timers = deps.timers ?? realTimers;
  let view: SettingsView | null = null;
  let draft: EngineSettings | null = null;
  const ui: UiState = { conn: "connecting", saving: false, dirty: false, issues: [], toast: null, hotkeyNotes: {} };
  const undoStack: UndoEntry[] = [];
  let saveTimer: unknown = null;
  let toastTimer: unknown = null;
  let covered: UiState["toast"] = null;
  let chain: Promise<void> | null = null;
  let nextIsUndo = false;
  let joins: UndoEntry | null = null;
  let isLeft = false;
  let saveGen = 0;
  let passed: HTMLElement | undefined;
  let changed: HTMLElement | undefined;

  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const isDirty = (): boolean => view !== null && draft !== null && !same(view.settings, draft);

  function placeOf(el: Element | null): HTMLElement | undefined {
    const control = controlOf(el);
    return control instanceof HTMLElement && deps.root.contains(control) ? control : undefined;
  }

  function byName(name: string | null | undefined): (HTMLElement & Partial<HTMLInputElement>) | undefined {
    return [...deps.root.querySelectorAll<HTMLElement & Partial<HTMLInputElement>>("[name]")].find((n) => n.getAttribute("name") === name && (n.type !== "radio" || n.checked));
  }

  deps.root.addEventListener("focusin", ({ target }) => {
    if (target instanceof Element && !isInNotice(target)) passed = placeOf(target) ?? passed;
  });

  function setConn(c: ConnState): void {
    if (ui.conn === c) return;
    ui.conn = c;
    deps.onConn?.(c);
  }

  function showToast(t: UiState["toast"]): void {
    if (toastTimer !== null) timers.clear(toastTimer);
    toastTimer = null;
    covered = null;
    ui.toast = t;
    if (t && t.kind !== "error") {
      hideLater(t.more === undefined && t.own?.undo === undefined ? TOAST_MS : OFFER_MS);
    }
  }

  function hideLater(ms: number): void {
    toastTimer = timers.set(() => {
      toastTimer = null;
      const box = deps.root.querySelector("[data-toast]");
      if (box?.matches(":hover") === true || box?.contains(document.activeElement) === true) return hideLater(TOAST_MS);
      uncover();
    }, ms);
  }

  function uncover(isNewPage = false): void {
    showToast(covered);
    updateToast(deps.root, ui, cb, isNewPage);
  }

  function schedule(ms: number): void {
    if (saveTimer !== null) timers.clear(saveTimer);
    saveTimer = timers.set(() => {
      saveTimer = null;
      background(startSave(), "settings/controller");
    }, ms);
  }

  const cb = {
    edit(mutate: (d: EngineSettings) => void, rerender = true): void {
      if (!draft) return;
      if (!isInNotice(document.activeElement)) changed = placeOf(document.activeElement);
      mutate(draft);
      isLeft = false;
      ui.dirty = isDirty();
      if (!ui.dirty) joins = null;
      if (!ui.dirty && (ui.issues.length || covered !== null || ui.toast?.kind === "error")) {
        ui.issues = [];
        showToast(null);
        if (!rerender) updateToast(deps.root, ui, cb);
      }
      if (rerender) paint();
      if (ui.dirty) schedule(rerender ? SAVE_DELAY_CHOICE_MS : SAVE_DELAY_TYPING_MS);
    },
    undo(): void {
      undo();
    },
    more(): void {
      const more = ui.toast?.more;
      if (more === undefined) return;
      const before = structuredClone(draft);
      cb.edit(more.press);
      if (ui.dirty && !same(before, draft)) joins = undoStack.at(-1) ?? null;
    },
    goBack(): void {
      for (const place of [changed, passed]) {
        const el = place?.isConnected === true ? place : byName(place?.getAttribute("name"));
        el?.focus({ preventScroll: true });
        if (el !== undefined && document.activeElement === el) return;
      }
    },
    discard(): void {
      if (!view || ui.saving) return;
      joins = null;
      if (saveTimer !== null) timers.clear(saveTimer);
      saveTimer = null;
      draft = structuredClone(view.settings);
      ui.dirty = false;
      ui.issues = [];
      showToast(null);
      paint();
    },
    ...(deps.voice ? { voice: deps.voice } : {}),
    ...(deps.open ? { open: deps.open } : {}),
    ...(deps.models ? { models: deps.models } : {}),
    ...(deps.proactive ? { proactive: { ...deps.proactive, reload: () => background(load(), "settings/controller") } } : {}),
    copy(text: string): void {
      const fn = deps.copy ?? ((t: string) => (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.resolve()));
      fn(text).catch(() => undefined);
    },
  };

  function paint(): void {
    whenNotRecording(paintNow);
  }

  function paintNow(): void {
    if (draft) deps.onDraft?.(draft);
    const holder = document.activeElement;
    const active = controlOf(holder) as (HTMLElement & Partial<HTMLInputElement>) | null;
    const name = active && deps.root.contains(active) ? active.getAttribute("name") : null;
    const caret = typeof active?.selectionStart === "number" ? active.selectionStart : null;
    render(deps.root, view, draft, ui, cb);
    if (name === null || document.activeElement === holder) return;
    const again = byName(name);
    if (!again) return;
    again.focus({ preventScroll: true });
    if (caret !== null && typeof again.setSelectionRange === "function") {
      try {
        again.setSelectionRange(caret, caret);
      } catch {
      }
    }
  }

  function startSave(): Promise<void> {
    if (chain) return chain;
    if (!isDirty() || saveTimer !== null) return Promise.resolve();
    chain = (async () => {
      try {
        while (isDirty() && saveTimer === null) {
          if (!(await saveOnce())) break;
        }
      } finally {
        chain = null;
      }
    })();
    return chain;
  }

  async function saveOnce(): Promise<boolean> {
    if (!draft || !view) return false;
    const undoing = nextIsUndo;
    nextIsUndo = false;
    ui.saving = true;
    saveGen++;
    try {
      return await saveOnceInner(undoing);
    } finally {
      ui.saving = false;
      saveGen++;
    }
  }

  async function saveOnceInner(undoing: boolean): Promise<boolean> {
    if (!draft || !view) return false;
    const base = view.settings;
    const sent = structuredClone(draft);
    const loaded = await loadSettings(deps.api);
    if (loaded.kind !== "ok" || !view) {
      ui.saving = false;
      if (loaded.kind !== "ok") setConn(loaded.kind);
      showToast({ kind: "error", text: "Not saved: the engine is not reachable." });
      updateToast(deps.root, ui, cb);
      return false;
    }
    setConn("connected");
    let latest = loaded;
    let toSave = mergeEdits(base, sent, latest.view.settings);
    let r = await saveSettings(deps.api, toSave, latest.view.revision);
    for (let writes = 1; r.kind === "conflict" && writes < MAX_WRITES; writes++) {
      latest = { kind: "ok", view: r.view };
      toSave = mergeEdits(base, sent, latest.view.settings);
      r = await saveSettings(deps.api, toSave, latest.view.revision);
    }
    ui.saving = false;
    if (r.kind === "ok") {
      const before = draft;
      const next = mergeEdits(sent, before ?? sent, r.view.settings);
      const statusChanged = !same(view.status, r.view.status) || !same(view.catalog, r.view.catalog);
      view = r.view;
      draft = next;
      ui.dirty = isDirty();
      ui.issues = [];
      setConn("connected");
      if (!undoing && !same(latest.view.settings, r.view.settings)) {
        const first = joins !== null && undoStack.at(-1) === joins ? undoStack.pop() : undefined;
        const before = first === undefined ? latest.view.settings : mergeEdits(first.after, first.before, latest.view.settings);
        undoStack.push({ before: structuredClone(before), after: structuredClone(r.view.settings) });
        if (undoStack.length > UNDO_DEPTH) undoStack.shift();
      }
      joins = null;
      const told = undoing ? undefined : deps.voice?.told?.(latest.view.settings, r.view.settings);
      showToast(isLeft ? null : { kind: undoing ? "undone" : "saved", text: undoing ? "Undone" : "Saved", ...told });
      deps.onSaved?.(structuredClone(r.view.settings));
      if (statusChanged || !same(before, draft)) paint();
      else updateToast(deps.root, ui, cb);
      return true;
    }
    if (r.kind === "invalid") {
      view = latest.view;
      const typedMeanwhile = !same(draft, sent);
      draft = typedMeanwhile && draft ? mergeEdits(sent, draft, toSave) : toSave;
      ui.dirty = isDirty();
      ui.issues = r.issues;
      showToast({ kind: "error", text: "Not saved. Fix the problem below, or discard the change.", discard: true });
      paint();
      return false;
    }
    if (r.kind === "conflict") {
      showToast({ kind: "error", text: "Not saved yet: settings kept changing elsewhere." });
      paint();
      return false;
    }
    setConn(r.kind);
    showToast({ kind: "error", text: "Not saved: the engine is not reachable." });
    paint();
    return false;
  }

  function undo(): boolean {
    const own = ui.toast?.own?.undo;
    if (own !== undefined) {
      own();
      return true;
    }
    if (!view || !draft || ui.saving || saveTimer !== null || isDirty()) return false;
    const entry = undoStack.pop();
    if (!entry) return false;
    draft = mergeEdits(entry.after, entry.before, view.settings);
    ui.dirty = isDirty();
    if (!ui.dirty) return true;
    nextIsUndo = true;
    isLeft = false;
    paint();
    background(startSave(), "settings/controller");
    return true;
  }

  async function read(isBusy: () => boolean): Promise<boolean> {
    if (ui.dirty || ui.saving || saveTimer !== null) {
      if (ui.dirty && !ui.saving && saveTimer === null && (ui.issues.length === 0 || ui.conn !== "connected")) await startSave();
      return false;
    }
    if (isBusy()) return false;
    const gen = saveGen;
    const r = await loadSettings(deps.api);
    if (ui.dirty || ui.saving || saveTimer !== null || gen !== saveGen || isBusy()) return false;
    if (r.kind === "ok") {
      if (hasOpenList(deps.root) && ui.conn === "connected" && ui.issues.length === 0 && same(view, r.view)) return true;
      view = r.view;
      draft = structuredClone(r.view.settings);
      ui.issues = [];
      if (ui.toast?.kind === "error" || covered !== null) showToast(null);
      setConn("connected");
    } else {
      setConn(r.kind);
    }
    paint();
    return r.kind === "ok";
  }

  async function load(): Promise<void> {
    await read(() => false);
  }

  async function flush(): Promise<void> {
    if (saveTimer !== null) {
      timers.clear(saveTimer);
      saveTimer = null;
      await startSave();
    }
    while (chain) await chain;
  }

  return {
    load,
    follow: () => read(deps.isBusy ?? (() => false)),
    seeKeys(keys) {
      if (view === null || same(view.status.keys, keys)) return;
      view = { ...view, status: { ...view.status, keys } };
      paint();
    },
    draft: () => draft,
    revision: () => view?.revision,
    connected: () => ui.conn === "connected",
    unsaved: isDirty,
    edit: (mutate) => cb.edit(mutate),
    setHotkeyNotes(notes) {
      ui.hotkeyNotes = notes;
      paint();
    },
    flush,
    undo,
    tell(from, notice) {
      if (notice === null && ui.toast?.own?.from !== from) return;
      if (notice === null) return uncover();
      const error = ui.toast?.kind === "error" ? ui.toast : covered;
      showToast({ kind: notice.undo === undefined ? "undone" : "saved", text: notice.text, own: { from, undo: notice.undo } });
      covered = error;
      updateToast(deps.root, ui, cb);
    },
    forgetUndo() {
      undoStack.length = 0;
      joins = null;
      if (ui.toast === null || ui.toast.kind === "error") return;
      uncover();
    },
    leave() {
      isLeft = true;
      if (ui.toast?.kind === "error") return;
      uncover(true);
    },
  };
}
