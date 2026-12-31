import type { SettingsApiDeps } from "../api.js";
import type { SettingsController, SettingsControllerDeps } from "../controller.js";
import type { PageId } from "../page-list.js";
import type { EngineSettings, SettingsView } from "../types.js";
import type { Callbacks, UiState } from "../ui-types.js";

export interface PageContext {
  api: SettingsApiDeps;
  head: HTMLElement;
  controller(): SettingsController;
  open(page: PageId): void;
}

export interface PageHooks {
  controls?: Pick<SettingsControllerDeps, "mac" | "oneKey" | "proactive" | "retention" | "voice">;
  onDraft?(draft: EngineSettings): void;
  onSaved?(settings: EngineSettings): void;
  onLoaded?(draft: EngineSettings): void;
  onOpen?(): void;
  onLeave?(): void;
  onFocus?(): void;
}

export interface SettingsPage {
  worksAlone?: true;
  cards?(view: SettingsView, draft: EngineSettings, ui: UiState, cb: Callbacks): (HTMLElement | null)[];
  mount?(host: HTMLElement, ctx: PageContext): PageHooks;
}

export function lead(text: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "st-lead";
  p.textContent = text;
  return p;
}

export function panelRoot(id: string, label: string, className = "card"): HTMLElement {
  const root = document.createElement("section");
  root.id = id;
  root.className = className;
  root.setAttribute("aria-label", label);
  return root;
}
