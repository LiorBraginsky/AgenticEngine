import type { ProactiveStatus } from "../proactive/api.js";
import type { PageId } from "./page-list.js";
import type { ServiceState } from "./remote-models.js";
import type { PageItem } from "./tabs.js";
import type { EngineSettings, HotkeyId, SettingsView } from "./types.js";

export type ConnState = "connecting" | "connected" | "unreachable" | "unauthorized" | "no-token";

export interface ToldMore {
  label: string;
  text: string;
  press(draft: EngineSettings): void;
}

export interface Told {
  text: string;
  more?: ToldMore;
}

export interface OwnNotice {
  from: string;
  undo?: (() => void) | undefined;
}

export interface UiState {
  conn: ConnState;
  saving: boolean;
  dirty: boolean;
  issues: string[];
  toast: { kind: "saved" | "undone" | "error"; text: string; discard?: boolean; more?: ToldMore; own?: OwnNotice } | null;
  hotkeyNotes: Partial<Record<HotkeyId, string>>;
}

export interface VoicePages {
  show(part: "main" | "languages" | "listens" | "speaks" | "library", view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement;
  browse(kind: "stt" | "tts", from?: string): void;
  redraw?(): void;
  told?(before: EngineSettings, after: EngineSettings): Told | undefined;
}

export interface ModelsPages {
  show(part: "models" | "thinks" | "model-tasks" | "add-for-tasks" | "get-models" | "connect" | "service" | "service-key" | "service-data", view: SettingsView, cb: Callbacks): HTMLElement[];
  stateOf?(provider: string): ServiceState;
}

export interface Callbacks {
  edit(mutate: (draft: EngineSettings) => void, rerender?: boolean): void;
  undo(): void;
  more?(): void;
  goBack?(): void;
  discard(): void;
  copy(text: string): void;
  proactive?: ProactiveSettingsCallbacks;
  voice?: VoicePages;
  open?(page: PageId, item?: PageItem): void;
  models?: ModelsPages;
}

export interface ProactiveSettingsApi {
  status(): Promise<ProactiveStatus | null>;
  unmute(): Promise<boolean>;
  restore(key: string): Promise<boolean>;
}
export interface ProactiveSettingsCallbacks extends ProactiveSettingsApi {
  reload(): void;
}
