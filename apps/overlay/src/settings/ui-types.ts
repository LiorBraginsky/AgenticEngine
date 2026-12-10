import type { ProactiveStatus } from "../proactive/api.js";
import type { EngineSettings, HotkeyId } from "./types.js";

export type ConnState = "connecting" | "connected" | "unreachable" | "unauthorized" | "no-token";

export interface UiState {
  conn: ConnState;
  saving: boolean;
  dirty: boolean;
  /** Problems the engine reported for the last save. */
  issues: string[];
  /** The autosave toast: "Saved · Undo", "Undone", or why a change was not saved. */
  toast: { kind: "saved" | "undone" | "error"; text: string; discard?: boolean } | null;
  /** Per key name: the result of the last "Save key". */
  keyNotes: Record<string, string>;
  /** Per hotkey: why the app could not take it (another app owns it, …). Absent = in use. */
  hotkeyNotes: Partial<Record<HotkeyId, string>>;
}

export interface Callbacks {
  /**
   * Change the draft; it is saved on its own (no Save button). `rerender: false` for
   * keystrokes, so the input keeps focus and the save waits for a pause in typing.
   */
  edit(mutate: (draft: EngineSettings) => void, rerender?: boolean): void;
  /** Undo the last saved change (the toast's Undo, ⌘Z). */
  undo(): void;
  /** Throw away an edit the engine rejected (the error toast's Discard). */
  discard(): void;
  copy(text: string): void;
  /** Store a key in the Keychain; the input is cleared whatever the outcome. */
  storeKey(name: string, provider: string, value: string): void;
  /** Speak-first status and its daemon-side actions; absent in tests and without a token. */
  proactive?: ProactiveSettingsCallbacks;
}

export interface ProactiveSettingsApi {
  status(): Promise<ProactiveStatus | null>;
  unmute(): Promise<boolean>;
  restore(key: string): Promise<boolean>;
}
export interface ProactiveSettingsCallbacks extends ProactiveSettingsApi {
  /** Load the settings again (after the daemon changed them). */
  reload(): void;
}
