import type { ProactiveStatus } from "../proactive/api.js";
import type { EngineSettings, HotkeyId } from "./types.js";

export type ConnState = "connecting" | "connected" | "unreachable" | "unauthorized" | "no-token";

export interface UiState {
  conn: ConnState;
  saving: boolean;
  dirty: boolean;
  issues: string[];
  toast: { kind: "saved" | "undone" | "error"; text: string; discard?: boolean } | null;
  keyNotes: Record<string, string>;
  keyEntry?: { name: string; input: HTMLInputElement } | undefined;
  hotkeyNotes: Partial<Record<HotkeyId, string>>;
}

export interface Callbacks {
  edit(mutate: (draft: EngineSettings) => void, rerender?: boolean): void;
  undo(): void;
  discard(): void;
  copy(text: string): void;
  storeKey(name: string, provider: string, value: string): void;
  proactive?: ProactiveSettingsCallbacks;
  voiceFallback?(lang: string): HTMLElement;
}

export interface ProactiveSettingsApi {
  status(): Promise<ProactiveStatus | null>;
  unmute(): Promise<boolean>;
  restore(key: string): Promise<boolean>;
}
export interface ProactiveSettingsCallbacks extends ProactiveSettingsApi {
  reload(): void;
}
