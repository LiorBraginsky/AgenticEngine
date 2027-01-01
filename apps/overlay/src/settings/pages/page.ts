import type { SettingsApiDeps } from "../api.js";
import type { SettingsController, SettingsControllerDeps } from "../controller.js";
import type { InnerId, PageId } from "../page-list.js";
import type { Found } from "../search.js";
import type { PageItem } from "../tabs.js";
import type { EngineSettings, SettingsView } from "../types.js";
import type { Callbacks, UiState } from "../ui-types.js";

export interface PageContext {
  api: SettingsApiDeps;
  head: HTMLElement;
  controller(): SettingsController;
  open(page: PageId, item?: PageItem): void;
  rename(page: PageId, item: PageItem): void;
}

export interface PageHooks {
  controls?: Pick<SettingsControllerDeps, "models" | "proactive" | "voice">;
  inner?: Partial<Record<InnerId, Pick<PageHooks, "onOpen" | "onLeave">>>;
  finds?(): readonly Found[];
  onDraft?(draft: EngineSettings): void;
  onSaved?(settings: EngineSettings): void;
  onLoaded?(draft: EngineSettings): void;
  onOpen?(item?: PageItem): void;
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
