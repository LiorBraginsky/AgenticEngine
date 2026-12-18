/**
 * Memory inside the palette: the same controller and views as the Memory window
 * (memory/controller.ts), mounted in the palette's body, with a quiet title row
 * ("‹ Back  Memory › History") in place of the search field. Back and Esc go one level up:
 * a section → Memory's home → the palette's commands (`exit`).
 *
 * While Memory is on screen the same liveness poll as the window's keeps an honest banner and
 * clears or re-fetches the open section; it stops when Memory is left. DOM only, no Tauri:
 * palette.ts places `header` and `element`, main.ts hands in the daemon access.
 * textContent and createElement only.
 */
import { pathOf } from "@agentic/contracts";
import { createMemoryController, type MemoryView } from "../memory/controller.js";
import type { MemoryApiDeps } from "../memory/memory-api.js";
import type { SectionId } from "../memory/sections.js";
import type { ConversationFeed } from "../conversation/feed.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createMemoryLiveness, type MemoryLiveness } from "../memory-liveness.js";
import { renderBanner } from "../memory/banner.js";
import { icon } from "../ui/ds.js";

/** Where Memory opens: its home, a section, or Facts with one fact marked. */
export type MemoryTarget = { section?: undefined } | { section: SectionId } | { section: "facts"; factId: string };

export interface PaletteMemoryDeps {
  api: MemoryApiDeps;
  /** Leave Memory: back to the palette's commands (Back or Esc at Memory's home). */
  exit: () => void;
  markers?: FeedMarkers;
  /** The conversation for History; the daemon's when left out. */
  feed?: ConversationFeed;
  /** Liveness poll interval (ms); the window's 3 s when left out. */
  pollMs?: number;
  now?: () => number;
}

export interface PaletteMemory {
  /** The title row, shown in the palette's search bar while Memory is open. */
  readonly header: HTMLElement;
  /** The body: banner, home, History, Facts. */
  readonly element: HTMLElement;
  /** Show Memory at `target` (home by default) and move the focus into it. */
  open(target?: MemoryTarget): void;
  /** One level up: a section → home → `exit`. */
  back(): void;
  /** The palette came back on screen with Memory open: re-check, re-fetch, focus inside. */
  shown(): void;
  /** Memory left the screen (the palette switched view): the liveness poll stops. */
  close(): void;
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
  // The section's name, announced when it changes (the focus lands on Back, not on the heading).
  const title = make("h2", "pl-mem-title", "Memory");
  title.setAttribute("aria-live", "polite");
  crumbs.append(rootCrumb, sep, title);
  header.append(back, crumbs);

  // `mem-root` scopes Memory's own styles (memory/memory-view.css) to this subtree.
  const element = make("section", "pl-mem mem-root");
  element.setAttribute("aria-label", "Memory");
  element.tabIndex = -1; // a click on empty space keeps the focus (and Esc) inside Memory
  const banner = make("p", "mem-banner");
  banner.hidden = true;
  const home = make("div", "mem-body pl-mem-home");
  home.setAttribute("aria-label", "Sections");
  const history = make("div", "mem-body mem-feed");
  const facts = make("div", "mem-body mem-facts");
  facts.setAttribute("aria-label", "Facts");
  element.append(banner, home, history, facts);

  let active = false;
  const controller = createMemoryController({
    api: deps.api,
    els: { title, back, home, history, facts },
    // Esc wherever the focus is in Memory: its title row or its body.
    keys: { addEventListener: (type, listener) => { header.addEventListener(type, listener); element.addEventListener(type, listener); } },
    onExit: () => deps.exit(),
    onView: (v) => {
      rootCrumb.hidden = v === "home";
      sep.hidden = v === "home";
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
      if (!active) return; // a check answered after Memory was left
      renderBanner(banner, state);
      controller.onLivenessState(state);
    },
    ...(deps.pollMs === undefined ? {} : { intervalMs: deps.pollMs }),
    isHidden: () => document.hidden,
  });

  /** The focus goes into Memory: the first section at home (Back inside a section, as the window does). */
  function focusInside(): void {
    if (controller.view() === "home") home.querySelector<HTMLElement>(".mem-section")?.focus();
  }

  return {
    header,
    element,
    open(target = {}): void {
      if (!active) { active = true; liveness.start(); }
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
      liveness.checkNow();
      controller.onShown();
      if (!element.contains(document.activeElement) && !header.contains(document.activeElement)) {
        if (controller.view() === "home") focusInside();
        else back.focus();
      }
    },
    close(): void {
      if (!active) return;
      active = false;
      liveness.stop();
    },
    view: () => controller.view(),
  };
}
