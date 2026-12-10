/**
 * Settings controller: owns the one draft object, talks to the API, re-renders.
 */
import { loadSettings, saveSettings, storeKey, type SettingsApiDeps } from "./api.js";
import { render, updateActions } from "./render.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { UiState } from "./ui-types.js";
import { mergeEdits } from "./merge.js";

export interface SettingsControllerDeps {
  api: SettingsApiDeps;
  root: HTMLElement;
  copy?: (text: string) => Promise<void>;
  /** Called with the saved settings after every successful save. */
  onSaved?: (settings: EngineSettings) => void;
}

export interface SettingsController {
  load(): Promise<void>;
  /** For tests and focus reloads: the current draft. */
  draft(): EngineSettings | null;
  /** What the app shell said when it applied the saved hotkeys. */
  setHotkeyNotes(notes: UiState["hotkeyNotes"]): void;
}

export function createSettingsController(deps: SettingsControllerDeps): SettingsController {
  let view: SettingsView | null = null;
  let draft: EngineSettings | null = null;
  const ui: UiState = { conn: "connecting", saving: false, dirty: false, issues: [], saved: false, keyNotes: {}, hotkeyNotes: {} };

  const isDirty = (): boolean => view !== null && draft !== null && JSON.stringify(view.settings) !== JSON.stringify(draft);

  const cb = {
    edit(mutate: (d: EngineSettings) => void, rerender = true): void {
      // A save in flight replaces the draft with the server copy: refuse edits until it lands.
      if (!draft || ui.saving) return;
      mutate(draft);
      ui.dirty = isDirty();
      if (ui.dirty) ui.saved = false;
      if (rerender) paint();
      else updateActions(deps.root, ui);
    },
    save(): void {
      void doSave();
    },
    revert(): void {
      if (!view) return;
      draft = structuredClone(view.settings);
      ui.dirty = false;
      ui.issues = [];
      paint();
    },
    storeKey(name: string, provider: string, value: string): void {
      void doStoreKey(name, provider, value);
    },
    copy(text: string): void {
      const fn = deps.copy ?? ((t: string) => (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.resolve()));
      fn(text).catch(() => undefined);
    },
  };

  function paint(): void {
    render(deps.root, view, draft, ui, cb);
  }

  async function doSave(): Promise<void> {
    if (!draft || ui.saving) return;
    ui.saving = true;
    ui.issues = [];
    paint();
    // Send only the user's edits on top of the latest server copy (see merge.ts), so a change
    // made elsewhere since this screen loaded (e.g. presence from the panel) is kept.
    // A write landing between this GET and the PUT can still be lost (no version check yet).
    const latest = await loadSettings(deps.api);
    if (latest.kind !== "ok" || !view) {
      // Never fall back to a blind overwrite of the whole draft.
      ui.saving = false;
      if (latest.kind !== "ok") ui.conn = latest.kind;
      paint();
      return;
    }
    const toSave = mergeEdits(view.settings, draft, latest.view.settings);
    const r = await saveSettings(deps.api, toSave);
    ui.saving = false;
    if (r.kind === "ok") {
      view = r.view;
      draft = structuredClone(r.view.settings);
      ui.dirty = false;
      ui.saved = true;
      ui.conn = "connected";
      deps.onSaved?.(structuredClone(r.view.settings));
    } else if (r.kind === "invalid") {
      // Show what was actually sent (the user's edits on the latest copy), so an issue in a
      // field changed elsewhere is visible and fixable here.
      view = latest.view;
      draft = toSave;
      ui.dirty = isDirty();
      ui.issues = r.issues;
    } else {
      ui.conn = r.kind;
    }
    paint();
  }

  async function doStoreKey(name: string, provider: string, value: string): Promise<void> {
    ui.keyNotes[name] = "Saving…";
    paint();
    const r = await storeKey(deps.api, provider, value);
    if (r.kind === "ok") {
      // Only the key list changes: keep unsaved edits in the draft.
      if (view) view = { ...view, status: { ...view.status, keys: r.view.status.keys } };
      ui.keyNotes[name] = "Saved to the Keychain.";
    } else if (r.kind === "not-stored") {
      ui.keyNotes[name] = `Not saved: ${r.detail}`;
    } else {
      ui.keyNotes[name] = "Not saved: the engine is not reachable.";
      ui.conn = r.kind;
    }
    paint();
  }

  async function load(): Promise<void> {
    // Never drop unsaved edits on a focus reload.
    if (ui.dirty || ui.saving) return;
    const r = await loadSettings(deps.api);
    // An edit or save may have started while the GET was in flight.
    if (ui.dirty || ui.saving) return;
    if (r.kind === "ok") {
      view = r.view;
      draft = structuredClone(r.view.settings);
      ui.conn = "connected";
    } else {
      ui.conn = r.kind;
    }
    paint();
  }

  return {
    load,
    draft: () => draft,
    setHotkeyNotes(notes) {
      ui.hotkeyNotes = notes;
      paint();
    },
  };
}
