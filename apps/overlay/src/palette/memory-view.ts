import { pathOf } from "@agentic/contracts";
import { createMemoryController, type MemoryView } from "../memory/controller.js";
import type { MemoryApiDeps } from "../memory/memory-api.js";
import { sectionHosts } from "../memory/section-list.js";
import type { SectionId } from "../memory/sections.js";
import type { ConversationFeed } from "../conversation/feed.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createMemoryLiveness, type MemoryLiveness } from "../memory-liveness.js";
import { renderBanner } from "../memory/banner.js";
import { icon, keycaps } from "../ui/ds.js";

export type MemoryTarget = { section?: undefined } | { section: SectionId } | { section: "facts"; factId: string };

export interface PaletteMemoryDeps {
  api: MemoryApiDeps;
  exit: () => void;
  openWindow?: () => void;
  openSettings?: () => void;
  markers?: FeedMarkers;
  feed?: ConversationFeed;
  pollMs?: number;
  timer?: { set: (cb: () => void, ms: number) => ReturnType<typeof setInterval>; clear: (h: ReturnType<typeof setInterval>) => void };
  hostKey?: (e: KeyboardEvent) => boolean;
  now?: () => number;
}

export interface PaletteMemory {
  readonly header: HTMLElement;
  readonly element: HTMLElement;
  open(target?: MemoryTarget): void;
  back(): void;
  shown(): void;
  pause(): void;
  close(): void;
  asking(): boolean;
  view(): MemoryView;
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createPaletteMemory(deps: PaletteMemoryDeps): PaletteMemory {
  const header = make("div", "pl-mem-head");
  const back = make("button", "pl-mem-back");
  back.type = "button";
  back.title = "Back (Esc)";
  back.append(icon("back", 13), document.createTextNode("Back"));
  const crumbs = make("div", "pl-mem-crumbs");
  const rootCrumb = make("span", "pl-mem-crumb", "Memory");
  const sep = make("span", "pl-mem-sep", "›");
  sep.setAttribute("aria-hidden", "true");
  rootCrumb.setAttribute("aria-hidden", "true");
  const heading = make("h2", "pl-mem-title");
  heading.setAttribute("aria-live", "polite");
  const srPrefix = make("span", "pl-sr");
  const title = make("span", "pl-mem-name", "Memory");
  heading.append(srPrefix, title);
  crumbs.append(rootCrumb, sep, heading);
  header.append(back, crumbs);
  if (deps.openWindow !== undefined) {
    const toWindow = make("button", "pl-mem-window");
    toWindow.type = "button";
    toWindow.title = "Open in window (⌘O)";
    toWindow.setAttribute("aria-keyshortcuts", "Meta+O Control+O");
    const keys = keycaps(["⌘", "O"], true);
    keys.setAttribute("aria-hidden", "true");
    toWindow.append(document.createTextNode("Open in window"), keys);
    toWindow.addEventListener("click", () => openInWindow());
    header.append(toWindow);
  }
  header.tabIndex = -1;

  const element = make("section", "pl-mem mem-root");
  element.setAttribute("aria-label", "Memory");
  element.tabIndex = -1;
  const banner = make("p", "mem-banner");
  banner.hidden = true;
  const home = make("div", "mem-body pl-mem-home");
  home.setAttribute("aria-label", "Sections");
  const hosts = sectionHosts();
  element.append(banner, home, ...Object.values(hosts));

  let active = false;
  function openInWindow(): void {
    if (!active) return;
    deps.openWindow?.();
    deps.exit();
  }
  let memoryKey: ((e: KeyboardEvent) => void) | undefined;
  const controller = createMemoryController({
    api: deps.api,
    els: { title, back, home, ...hosts },
    keys: { addEventListener: (_type, listener) => { memoryKey = listener; } },
    onExit: () => deps.exit(),
    onView: (v) => {
      rootCrumb.hidden = v === "home";
      sep.hidden = v === "home";
      srPrefix.textContent = v === "home" ? "" : "Memory, ";
      back.setAttribute("aria-label", v === "home" ? "Back to commands" : "Back to Memory");
    },
    ...(deps.feed === undefined ? {} : { feed: deps.feed }),
    ...(deps.markers === undefined ? {} : { markers: deps.markers }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  controller.start();

  const liveness: MemoryLiveness = createMemoryLiveness({
    fetchFn: (u, i) => deps.api.fetchFn(u, i),
    url: `${deps.api.baseUrl}${pathOf("memory.threads")}`,
    token: deps.api.token,
    onState: (state) => {
      if (!active) return;
      renderBanner(banner, state);
      controller.onLivenessState(state);
    },
    ...(deps.pollMs === undefined ? {} : { intervalMs: deps.pollMs }),
    ...(deps.timer === undefined ? {} : { setIntervalFn: deps.timer.set, clearIntervalFn: deps.timer.clear }),
    isHidden: () => document.hidden,
  });

  const hostKey = (e: KeyboardEvent): void => {
    if (deps.hostKey?.(e) === true) e.stopPropagation();
  };
  const docKey = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    if (deps.openSettings !== undefined && mod && e.key === ",") {
      e.preventDefault();
      deps.openSettings();
      return;
    }
    if (deps.openWindow !== undefined && mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o"
      && !(e.target instanceof HTMLElement && e.target.closest("textarea, input") !== null)) {
      e.preventDefault();
      openInWindow();
      return;
    }
    memoryKey?.(e);
  };

  function activate(): void {
    if (active) return;
    active = true;
    document.addEventListener("keydown", hostKey, true);
    document.addEventListener("keydown", docKey);
    liveness.start();
  }
  function deactivate(): void {
    if (!active) return;
    active = false;
    liveness.stop();
    document.removeEventListener("keydown", hostKey, true);
    document.removeEventListener("keydown", docKey);
    controller.dropQuestions();
  }

  function focusInside(): void {
    if (controller.view() === "home") home.querySelector<HTMLElement>(".mem-section")?.focus();
  }

  return {
    header,
    element,
    open(target = {}): void {
      activate();
      if (target.section === undefined) {
        if (controller.view() !== "home") controller.home();
        focusInside();
      } else if ("factId" in target) controller.openFact(target.factId);
      else controller.open(target.section);
    },
    back(): void {
      if (controller.view() === "home") deps.exit();
      else controller.home();
    },
    shown(): void {
      if (active) liveness.checkNow();
      else activate();
      controller.onShown();
      if (!element.contains(document.activeElement) && !header.contains(document.activeElement)) {
        if (controller.view() === "home") focusInside();
        else back.focus();
      }
    },
    pause: deactivate,
    close(): void {
      deactivate();
      if (controller.view() !== "home") controller.home();
    },
    asking: () => controller.asking(),
    view: () => controller.view(),
  };
}
