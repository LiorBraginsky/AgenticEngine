/**
 * Memory inside the palette: the same controller and views as the Memory window
 * (memory/controller.ts), mounted in the palette's body, with a quiet title row
 * ("‹ Back  Memory › History") in place of the search field. Back and Esc go one level up:
 * a section → Memory's home → the palette's commands (`exit`). With `openWindow`, "Open in window"
 * (⌘O, Ctrl+O) at the row's end shows the Memory window and leaves Memory here through `exit`
 * (an open question closes unconfirmed, as on any way out).
 *
 * While Memory is on screen it owns the keys at the document (the host's key handling first:
 * voice's Esc, the auto-close cancel), and the same liveness poll as the window's keeps an honest
 * banner and clears or re-fetches the open section. `pause` (the palette hid) and `close` (Memory
 * was left) stop both and close any open question. DOM only, no Tauri: palette.ts places
 * `header` and `element`, main.ts hands in the daemon access. textContent and createElement only.
 */
import { pathOf } from "@agentic/contracts";
import { createMemoryController, type MemoryView } from "../memory/controller.js";
import type { MemoryApiDeps } from "../memory/memory-api.js";
import type { SectionId } from "../memory/sections.js";
import type { ConversationFeed } from "../conversation/feed.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createMemoryLiveness, type MemoryLiveness } from "../memory-liveness.js";
import { renderBanner } from "../memory/banner.js";
import { icon, keycaps } from "../ui/ds.js";

/** Where Memory opens: its home, a section, or Facts with one fact marked. */
export type MemoryTarget = { section?: undefined } | { section: SectionId } | { section: "facts"; factId: string };

export interface PaletteMemoryDeps {
  api: MemoryApiDeps;
  /** Leave Memory: back to the palette's commands (Back or Esc at Memory's home). */
  exit: () => void;
  /** Show the Memory window (more room than the palette); no "Open in window" control when left out. */
  openWindow?: () => void;
  markers?: FeedMarkers;
  /** The conversation for History; the daemon's when left out. */
  feed?: ConversationFeed;
  /** Liveness poll interval (ms); the window's 3 s when left out. */
  pollMs?: number;
  /** The poll's timer (tests); setInterval when left out. */
  timer?: { set: (cb: () => void, ms: number) => ReturnType<typeof setInterval>; clear: (h: ReturnType<typeof setInterval>) => void };
  /**
   * Runs first on every key while Memory is shown, as it does in the palette's field (voice's
   * Esc, cancelling a pending auto-close); true when it used the key, which Memory then ignores.
   */
  hostKey?: (e: KeyboardEvent) => boolean;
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
  /** The palette came back on screen with Memory open: the poll and keys resume, re-fetch, focus inside. */
  shown(): void;
  /** The palette left the screen with Memory open: the poll and the keys stop, open questions close. */
  pause(): void;
  /** Memory was left (any way): as `pause`, and the next open starts at its home. */
  close(): void;
  /** A destructive question is open (History's Forget question, an armed fact Forget). */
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
  rootCrumb.setAttribute("aria-hidden", "true"); // the heading says "Memory" itself
  // The section's name, announced when it changes (the focus lands on Back, not on the heading).
  // Read as "Memory, History": the first part is for screen readers only (the crumb shows it).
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
  header.tabIndex = -1; // a click on the title row keeps the focus in Memory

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
  /** The Memory window comes up; Memory here is left the one way (`exit`), which closes any question. */
  function openInWindow(): void {
    if (!active) return;
    deps.openWindow?.();
    deps.exit();
  }
  // The controller's Esc handling; called from the document listener below while Memory is shown,
  // so a focus that fell to <body> (a redraw, a click on nothing) still reaches it.
  let memoryKey: ((e: KeyboardEvent) => void) | undefined;
  const controller = createMemoryController({
    api: deps.api,
    els: { title, back, home, history, facts },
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
      if (!active) return; // a check answered after Memory was left
      renderBanner(banner, state);
      controller.onLivenessState(state);
    },
    ...(deps.pollMs === undefined ? {} : { intervalMs: deps.pollMs }),
    ...(deps.timer === undefined ? {} : { setIntervalFn: deps.timer.set, clearIntervalFn: deps.timer.clear }),
    isHidden: () => document.hidden,
  });

  // The host's keys first, in the capture phase (before a Forget question's own Esc); a key it
  // used goes no further. Memory's Esc in the bubble phase, after the question had its turn.
  const hostKey = (e: KeyboardEvent): void => {
    if (deps.hostKey?.(e) === true) e.stopPropagation();
  };
  const docKey = (e: KeyboardEvent): void => {
    const mod = e.metaKey || e.ctrlKey;
    // ⌘O / Ctrl+O, but not while a fact's editor has the keys (as with Esc there).
    if (deps.openWindow !== undefined && mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o"
      && !(e.target instanceof HTMLElement && e.target.closest("textarea, input") !== null)) {
      e.preventDefault();
      openInWindow();
      return;
    }
    memoryKey?.(e);
  };

  /** Memory comes on screen: the poll (one check now) and the keys. */
  function activate(): void {
    if (active) return;
    active = true;
    document.addEventListener("keydown", hostKey, true);
    document.addEventListener("keydown", docKey);
    liveness.start();
  }
  /** Memory leaves the screen: no poll, no keys, no open question. */
  function deactivate(): void {
    if (!active) return;
    active = false;
    liveness.stop();
    document.removeEventListener("keydown", hostKey, true);
    document.removeEventListener("keydown", docKey);
    controller.dropQuestions();
  }

  /** The focus goes into Memory: the first section at home (Back inside a section, as the window does). */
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
