/**
 * controller — the Memory window: a home list of sections, and the section the user opened
 * (History: the one conversation; Facts: what Engine knows). Esc or Back returns home.
 * Thin glue: DOM building lives in sections.ts / render.ts / conversation/feed-view.ts, fetching
 * in memory-api.ts / memory-write.ts. Honest states throughout (locked / daemon-down / empty).
 *
 * Liveness coupling: memory.ts forwards the banner's per-poll state. A repeated state is a no-op
 * (no re-fetch every 3 s); a transition into a down state clears the open section to the
 * banner's message; a transition back to connected re-fetches it (recovery without a restart).
 */
import type { ShellState } from "../memory-liveness.js";
import type { ConversationFeed, FeedLoad } from "../conversation/feed.js";
import { attachFeedView, type FeedView } from "../conversation/feed-view.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createDaemonFeed } from "../conversation/daemon-feed.js";
import { fetchFacts, type MemoryApiDeps } from "./memory-api.js";
import { renderFacts, renderState } from "./render.js";
import { forgetFact, editFact, type WriteResult } from "./memory-write.js";
import { SECTIONS, renderHome, type SectionId } from "./sections.js";

export interface MemoryControllerEls {
  /** The window title: "Memory" at home, the section's title inside one. */
  title: HTMLElement;
  back: HTMLElement;
  home: HTMLElement;
  /** History's scrolling element. */
  history: HTMLElement;
  facts: HTMLElement;
}
export interface MemoryControllerDeps {
  api: MemoryApiDeps;
  els: MemoryControllerEls;
  /** The conversation; the daemon's when left out. */
  feed?: ConversationFeed;
  /** Label rows in History (where rituals started). */
  markers?: FeedMarkers;
  /** Where Esc is listened for (the window's document by default). */
  keys?: Pick<Document, "addEventListener">;
  now?: () => number;
}
export type MemoryView = "home" | SectionId;
export interface MemoryController {
  start(): void;
  open(section: SectionId): void;
  home(): void;
  view(): MemoryView;
  /** Called by memory.ts on EVERY liveness poll result; de-dupes internally. */
  onLivenessState(state: ShellState): void;
  /** The window came to the front (opened from the palette or the tray, or focused again). */
  onShown(): void;
}

const LOCKED = "🔒 Token rejected — the engine did not accept this token.";
const DOWN = "Daemon unreachable — is the engine running?";
const REJECTED = "Action rejected by the engine — please refresh and retry.";
const NOTHING_SAID = "Nothing said yet. What you and Engine say shows here.";

export function createMemoryController(deps: MemoryControllerDeps): MemoryController {
  const { els } = deps;
  const feed = deps.feed ?? createDaemonFeed(deps.api);
  let current: MemoryView = "home";
  let lastLiveness: ShellState | undefined;
  // A load answered after a down transition (or a newer load) must not paint over it.
  let loadGen = 0;
  // History shows a state message instead of the feed: the next good load redraws the feed.
  let historyCovered = true;

  const historyView: FeedView = attachFeedView({
    scroller: els.history,
    feed,
    // A state message (loading, locked, down) owns the view: a late load never paints over it.
    canDraw: () => !historyCovered,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.markers === undefined ? {} : { markers: deps.markers }),
    empty: () => {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = NOTHING_SAID;
      return p;
    },
  });

  function show(view: MemoryView): void {
    current = view;
    els.home.hidden = view !== "home";
    els.history.hidden = view !== "history";
    els.facts.hidden = view !== "facts";
    els.back.hidden = view === "home";
    els.title.textContent = view === "home" ? "Memory" : (SECTIONS.find((s) => s.id === view)?.title ?? "Memory");
  }

  function stateText(r: FeedLoad | { kind: "unauthorized" | "unreachable" }): string {
    return r.kind === "unauthorized" ? LOCKED : DOWN;
  }

  async function loadHistory(): Promise<void> {
    const gen = ++loadGen;
    if (!feed.loaded()) { renderState(els.history, "Loading…"); historyCovered = true; }
    const r = await historyView.refresh();
    if (gen !== loadGen) return;
    if (r.kind !== "ok") { renderState(els.history, stateText(r)); historyCovered = true; return; }
    if (historyCovered) { historyCovered = false; historyView.render("bottom"); }
  }

  /** The user is in the middle of changing a fact: an open editor or an armed Forget. */
  function beingChanged(): boolean {
    return els.facts.querySelector("textarea, .armed") !== null;
  }

  async function loadFacts(opts: { quiet?: boolean; force?: boolean } = {}): Promise<void> {
    const gen = ++loadGen;
    if (opts.quiet !== true) renderState(els.facts, "Loading…");
    const r = await fetchFacts(deps.api);
    if (gen !== loadGen) return;
    if (opts.quiet === true && opts.force !== true && beingChanged()) return; // an editor opened meanwhile
    if (r.kind !== "ok") { renderState(els.facts, stateText(r)); return; }
    renderFacts(els.facts, r.data.facts, {
      onForget: (factId) => void forgetFact(deps.api, factId).then(handleWriteResult),
      onEditFact: (factId, newText) => void editFact(deps.api, factId, newText).then(handleWriteResult),
    });
  }

  /** Map a write result to an honest state — NEVER a fake success. */
  function handleWriteResult(r: WriteResult): void {
    if (current !== "facts") return; // the user left Facts meanwhile; the next open re-fetches
    switch (r.kind) {
      case "ok":           // the change landed → re-fetch so it shows
      case "stale":        // the fact is already gone → a re-fetch reconciles
        void loadFacts({ quiet: true, force: true }); return;
      case "unauthorized": applyDownState("unauthorized"); return;
      case "unreachable":  applyDownState("unreachable"); return;
      case "bad_request":  renderState(els.facts, REJECTED); return;
    }
  }

  function refreshCurrent(): void {
    if (current === "history") void loadHistory();
    else if (current === "facts") void loadFacts();
  }

  /** Clear the open section to the banner's honest state. Also re-arms the liveness de-dupe, so
   *  the next "connected" poll after a write-path failure is a real transition (recovers). */
  function applyDownState(state: ShellState): void {
    loadGen++;
    lastLiveness = state;
    const msg = state === "unauthorized" ? LOCKED : DOWN;
    if (current === "history") { renderState(els.history, msg); historyCovered = true; }
    else if (current === "facts") renderState(els.facts, msg);
  }

  function open(section: SectionId): void {
    show(section);
    els.back.focus(); // keyboard and screen-reader users land inside the section
    if (section === "history") {
      // Opens on the latest messages; what was loaded before shows at once, then a quiet re-fetch.
      if (feed.loaded() && !historyCovered) historyView.render("bottom");
      void loadHistory();
    } else {
      void loadFacts();
    }
  }

  /** Back home; the section row the user came from gets the focus back. */
  function home(): void {
    const left = current;
    loadGen++;
    show("home");
    if (left !== "home") els.home.querySelector<HTMLElement>(`[data-section="${left}"]`)?.focus();
  }

  function onLivenessState(state: ShellState): void {
    const prev = lastLiveness;
    lastLiveness = state;
    if (prev === state) return; // a repeated poll: no re-fetch every 3 s
    if (state === "connected") {
      if (prev !== undefined) refreshCurrent(); // down → up: recover without a restart
      return;
    }
    applyDownState(state);
  }

  /**
   * The webview is built hidden when the app starts and reused on every open: re-fetch what is
   * on screen. History redraws only when something changed, so the reader's place stays. Facts
   * being edited are left alone. While the daemon is down the liveness poll owns the view.
   */
  function onShown(): void {
    if (lastLiveness !== undefined && lastLiveness !== "connected") return;
    if (current === "history") void loadHistory();
    else if (current === "facts" && !beingChanged()) void loadFacts({ quiet: true });
  }

  function start(): void {
    renderHome(els.home, SECTIONS, open);
    // The conversation scrolls by keyboard too (arrows, Page Up) once it has the focus.
    els.history.tabIndex = 0;
    els.history.setAttribute("aria-label", "Conversation history");
    els.back.addEventListener("click", home);
    (deps.keys ?? document).addEventListener("keydown", (e: Event) => {
      const k = e as KeyboardEvent;
      if (k.key !== "Escape" || current === "home") return;
      // Esc in a fact's editor belongs to the editor, not the window.
      if (k.target instanceof HTMLElement && k.target.closest("textarea, input") !== null) return;
      k.preventDefault();
      home();
    });
    show("home");
  }

  return { start, open, home, view: () => current, onLivenessState, onShown };
}
