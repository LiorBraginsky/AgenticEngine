/**
 * Settings controller: owns the one draft object, talks to the API, re-renders.
 *
 * Autosave (redesign v1, G-11 / audit A-20): there is no Save or Revert button. Every edit is
 * saved on its own, a choice at once and typing after a short pause, and the toast offers
 * Undo. A save still sends only the user's edits on top of the latest server copy
 * (merge.ts), so a change made elsewhere meanwhile (presence from the panel) is kept.
 * Edits made while a save is in flight stay in the draft and go out in the next save.
 */
import { loadSettings, MAX_WRITES, saveSettings, storeKey, type SettingsApiDeps } from "./api.js";
import { render, updateToast } from "./render.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { ConnState, ProactiveSettingsApi, UiState } from "./ui-types.js";
import { mergeEdits } from "./merge.js";

/** A choice (popup, switch, shortcut) is saved at once; typing waits for a pause. */
export const SAVE_DELAY_CHOICE_MS = 0;
export const SAVE_DELAY_TYPING_MS = 600;
/** How long "Saved · Undo" stays up. */
export const TOAST_MS = 6000;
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
  /** Called with the saved settings after every successful save. */
  onSaved?: (settings: EngineSettings) => void;
  /** Told the connection state on every change (the sidebar footer shows it). */
  onConn?: (state: ConnState) => void;
  /** Injected in tests; real timers otherwise. */
  timers?: Timers;
  /** Speak-first status, Unmute and Restore (proactive/api.ts). */
  proactive?: ProactiveSettingsApi;
}

export interface SettingsController {
  load(): Promise<void>;
  /** For tests and focus reloads: the current draft. */
  draft(): EngineSettings | null;
  /** What the app shell said when it applied the saved hotkeys. */
  setHotkeyNotes(notes: UiState["hotkeyNotes"]): void;
  /** Save a pending edit now (window blur) and resolve when nothing is left to save. */
  flush(): Promise<void>;
  /** Undo the last saved change. False when there is nothing to undo right now. */
  undo(): boolean;
}

interface UndoEntry {
  before: EngineSettings;
  after: EngineSettings;
}

export function createSettingsController(deps: SettingsControllerDeps): SettingsController {
  const timers = deps.timers ?? realTimers;
  let view: SettingsView | null = null;
  let draft: EngineSettings | null = null;
  const ui: UiState = { conn: "connecting", saving: false, dirty: false, issues: [], toast: null, keyNotes: {}, hotkeyNotes: {} };
  const undoStack: UndoEntry[] = [];
  let saveTimer: unknown = null;
  let toastTimer: unknown = null;
  /** Resolves when the running save chain ends. */
  let chain: Promise<void> | null = null;
  /** The next save was asked for by Undo: it shows "Undone" and adds no undo entry. */
  let nextIsUndo = false;
  /** Bumped when a save starts and ends: a focus reload whose GET overlapped one is stale. */
  let saveGen = 0;

  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const isDirty = (): boolean => view !== null && draft !== null && !same(view.settings, draft);

  function setConn(c: ConnState): void {
    if (ui.conn === c) return;
    ui.conn = c;
    deps.onConn?.(c);
  }

  function showToast(t: UiState["toast"]): void {
    if (toastTimer !== null) timers.clear(toastTimer);
    toastTimer = null;
    ui.toast = t;
    // A problem stays until the next save; a confirmation fades.
    if (t && t.kind !== "error") {
      toastTimer = timers.set(() => {
        toastTimer = null;
        ui.toast = null;
        updateToast(deps.root, ui, cb);
      }, TOAST_MS);
    }
  }

  function schedule(ms: number): void {
    if (saveTimer !== null) timers.clear(saveTimer);
    saveTimer = timers.set(() => {
      saveTimer = null;
      void startSave();
    }, ms);
  }

  const cb = {
    edit(mutate: (d: EngineSettings) => void, rerender = true): void {
      if (!draft) return;
      mutate(draft);
      ui.dirty = isDirty();
      // Changed back to what is stored: a rejected save's problem no longer applies.
      if (!ui.dirty && (ui.issues.length || ui.toast?.kind === "error")) {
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
    discard(): void {
      // Throw away an edit the engine rejected: back to the stored settings.
      if (!view || ui.saving) return;
      if (saveTimer !== null) timers.clear(saveTimer);
      saveTimer = null;
      draft = structuredClone(view.settings);
      ui.dirty = false;
      ui.issues = [];
      showToast(null);
      paint();
    },
    storeKey(name: string, provider: string, value: string): void {
      void doStoreKey(name, provider, value);
    },
    ...(deps.proactive ? { proactive: { ...deps.proactive, reload: () => void load() } } : {}),
    copy(text: string): void {
      const fn = deps.copy ?? ((t: string) => (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.resolve()));
      fn(text).catch(() => undefined);
    },
  };

  /** Re-render, keeping keyboard focus (and the caret) in the field the user was in. */
  function paint(): void {
    // Duck-typed (no instanceof): the test DOM does not expose every element class globally.
    const active = document.activeElement as (HTMLElement & Partial<HTMLInputElement>) | null;
    const name = active && deps.root.contains(active) ? active.getAttribute("name") : null;
    const caret = typeof active?.selectionStart === "number" ? active.selectionStart : null;
    render(deps.root, view, draft, ui, cb);
    if (name === null) return;
    const again = [...deps.root.querySelectorAll<HTMLElement & Partial<HTMLInputElement>>("[name]")].find((n) => n.getAttribute("name") === name);
    if (!again) return;
    again.focus();
    if (caret !== null && typeof again.setSelectionRange === "function") {
      try {
        again.setSelectionRange(caret, caret);
      } catch {
        /* an input type without a caret */
      }
    }
  }

  function startSave(): Promise<void> {
    if (!chain) {
      chain = (async () => {
        try {
          // Stop when a typing pause is still pending: its timer starts the next save.
          while (isDirty() && saveTimer === null) {
            if (!(await saveOnce())) break;
          }
        } finally {
          chain = null;
        }
      })();
    }
    return chain;
  }

  /** One GET + merge + PUT. False when the chain should stop (rejected or unreachable). */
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
    // Send only the user's edits on top of the latest server copy (see merge.ts), so a change
    // made elsewhere since this screen loaded (e.g. presence from the panel) is kept.
    // The PUT carries the revision of that copy: when a write lands between this GET and the
    // PUT, the Engine refuses ours and sends what it has now, and the merge runs again on that.
    const loaded = await loadSettings(deps.api);
    if (loaded.kind !== "ok" || !view) {
      // Never fall back to a blind overwrite of the whole draft. The edit stays in the draft
      // and goes out with the next edit or when the window regains focus.
      ui.saving = false;
      if (loaded.kind !== "ok") setConn(loaded.kind);
      showToast({ kind: "error", text: "Not saved: the engine is not reachable." });
      updateToast(deps.root, ui, cb);
      return false;
    }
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
      // Edits typed while this save was in flight are kept on top of what was stored.
      const next = mergeEdits(sent, before ?? sent, r.view.settings);
      const statusChanged = !same(view.status, r.view.status) || !same(view.catalog, r.view.catalog);
      view = r.view;
      draft = next;
      ui.dirty = isDirty();
      ui.issues = [];
      setConn("connected");
      if (!undoing && !same(latest.view.settings, r.view.settings)) {
        undoStack.push({ before: structuredClone(latest.view.settings), after: structuredClone(r.view.settings) });
        if (undoStack.length > UNDO_DEPTH) undoStack.shift();
      }
      showToast({ kind: undoing ? "undone" : "saved", text: undoing ? "Undone" : "Saved" });
      deps.onSaved?.(structuredClone(r.view.settings));
      // Repaint the whole form only when it would show something new; otherwise keep the
      // DOM (and the field being typed in) and refresh just the toast.
      if (statusChanged || !same(before, draft)) paint();
      else updateToast(deps.root, ui, cb);
      return true;
    }
    if (r.kind === "invalid") {
      // Show what was actually sent (the user's edits on the latest copy), so an issue in a
      // field changed elsewhere is visible and fixable here. Not retried until the next edit.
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
      // Other writers kept getting in first. The edit stays in the draft and goes out with the
      // next edit or when the window regains focus; nothing of theirs was overwritten.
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
    if (!view || !draft || ui.saving || saveTimer !== null || isDirty()) return false;
    const entry = undoStack.pop();
    if (!entry) return false;
    // Put back only the fields that save changed, on top of whatever is stored now.
    draft = mergeEdits(entry.after, entry.before, view.settings);
    ui.dirty = isDirty();
    if (!ui.dirty) return true;
    nextIsUndo = true;
    paint();
    void startSave();
    return true;
  }

  async function doStoreKey(name: string, provider: string, value: string): Promise<void> {
    ui.keyNotes[name] = "Saving…";
    paint();
    const r = await storeKey(deps.api, provider, value);
    if (r.kind === "ok") {
      // Only the key list changes: keep the draft.
      if (view) view = { ...view, status: { ...view.status, keys: r.view.status.keys } };
      ui.keyNotes[name] = "Saved to the Keychain.";
    } else if (r.kind === "not-stored") {
      ui.keyNotes[name] = `Not saved: ${r.detail}`;
    } else {
      ui.keyNotes[name] = "Not saved: the engine is not reachable.";
      setConn(r.kind);
    }
    paint();
  }

  async function load(): Promise<void> {
    // Never drop edits that are not saved yet on a focus reload: send them instead.
    if (ui.dirty || ui.saving || saveTimer !== null) {
      if (ui.dirty && !ui.saving && saveTimer === null && ui.issues.length === 0) await startSave();
      return;
    }
    const gen = saveGen;
    const r = await loadSettings(deps.api);
    // An edit or save may have started (or even finished) while the GET was in flight: then
    // this reply may predate it, and the form keeps what it has.
    if (ui.dirty || ui.saving || saveTimer !== null || gen !== saveGen) return;
    if (r.kind === "ok") {
      view = r.view;
      draft = structuredClone(r.view.settings);
      ui.issues = [];
      if (ui.toast?.kind === "error") showToast(null);
      setConn("connected");
    } else {
      setConn(r.kind);
    }
    paint();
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
    draft: () => draft,
    setHotkeyNotes(notes) {
      ui.hotkeyNotes = notes;
      paint();
    },
    flush,
    undo,
  };
}
