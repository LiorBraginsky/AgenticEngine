import type { EngineSettings } from "./types.js";

export type ConnState = "connecting" | "connected" | "unreachable" | "unauthorized" | "no-token";

export interface UiState {
  conn: ConnState;
  saving: boolean;
  dirty: boolean;
  /** Problems the engine reported for the last save. */
  issues: string[];
  /** The last save succeeded and nothing changed since. */
  saved: boolean;
}

export interface Callbacks {
  /** Change the draft. `rerender: false` for keystrokes, so the input keeps focus. */
  edit(mutate: (draft: EngineSettings) => void, rerender?: boolean): void;
  save(): void;
  revert(): void;
  copy(text: string): void;
}
