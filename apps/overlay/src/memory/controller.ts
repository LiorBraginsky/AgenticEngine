/**
 * controller — Memory: a home list of sections, and the section the user opened (History: the
 * one conversation; Facts: what Engine knows). Esc or Back returns home. Hosted twice with the
 * same views: the Memory window page (memory.ts) and the palette's Memory view
 * (palette/memory-view.ts); the host hands in its elements, where Esc is listened for, and
 * (palette) what Back and Esc do at home.
 * Thin glue: DOM building lives in sections.ts / render.ts / conversation/feed-view.ts, fetching
 * in memory-api.ts / memory-write.ts. Honest states throughout (locked / daemon-down / empty).
 *
 * Liveness coupling: memory.ts forwards the banner's per-poll state. A repeated state is a no-op
 * (no re-fetch every 3 s); a transition into a down state clears the open section to the
 * banner's message; a transition back to connected re-fetches it (recovery without a restart).
 */
import type { ShellState } from "../memory-liveness.js";
import type { ConversationFeed, FeedLoad, FeedMessage } from "../conversation/feed.js";
import { attachFeedView, type FeedView } from "../conversation/feed-view.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createDaemonFeed } from "../conversation/daemon-feed.js";
import { openLink } from "../connectors/connectors-api.js";
import { fetchFacts, type MemoryApiDeps } from "./memory-api.js";
import { renderFacts, renderState } from "./render.js";
import { forgetFact, editFact, forgetMessage, forgetDay, type WriteResult } from "./memory-write.js";
import { disarmForget } from "./actions.js";
import { buildMessageActions, localDayBounds, type Confirming, type ForgetKind } from "./message-actions.js";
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
  keys?: KeyTarget;
  /**
   * Leave Memory (the palette's Memory view): Back stays shown at home, and Back or Esc there
   * calls this. Without it (the window) home is the top: no Back, Esc does nothing.
   */
  onExit?: () => void;
  /** Every change of view (home or a section), after it is shown. */
  onView?: (view: MemoryView) => void;
  now?: () => number;
  /** BCP 47 locale(s) for times and dates in History (the feed's and the Forget question's). */
  locale?: string | readonly string[];
}
export type MemoryView = "home" | SectionId;
/** A document, or an element whose subtree holds the focus while Memory is in use. */
export interface KeyTarget {
  addEventListener(type: "keydown", listener: (e: KeyboardEvent) => void): void;
}
export interface MemoryController {
  start(): void;
  open(section: SectionId): void;
  home(): void;
  /** Open Facts with this fact marked, in view and focused (as a reply's memory line does). */
  openFact(factId: string): void;
  view(): MemoryView;
  /** Called by memory.ts on EVERY liveness poll result; de-dupes internally. */
  onLivenessState(state: ShellState): void;
  /** The window came to the front (opened from the palette or the tray, or focused again). */
  onShown(): void;
  /** A destructive question is open: History's Forget question, or an armed Forget on a fact. */
  asking(): boolean;
  /** Close every open question unsent (History's, an armed fact Forget): the host left the screen. */
  dropQuestions(): void;
}

const LOCKED = "🔒 Token rejected — the engine did not accept this token.";
const DOWN = "Daemon unreachable — is the engine running?";
const REJECTED = "Action rejected by the engine — please refresh and retry.";
const NOTHING_SAID = "Nothing said yet. What you and Engine say shows here.";

export function createMemoryController(deps: MemoryControllerDeps): MemoryController {
  const { els } = deps;
  const feed = deps.feed ?? createDaemonFeed(deps.api);
  const clock = deps.now ?? Date.now;
  let current: MemoryView = "home";
  let lastLiveness: ShellState | undefined;
  // A load answered after a down transition (or a newer load) must not paint over it.
  let loadGen = 0;
  // History shows a state message instead of the feed: the next good load redraws the feed.
  let historyCovered = true;
  // The Forget question open on one History row (by its key), if any.
  let confirming: (Confirming & { key: string }) | undefined;
  // A fact opened from a History reply's memory line: Facts shows it once loaded.
  let pendingFact: string | undefined;
  // The fact row the focus was in (or a write came from) when Facts was redrawn: the focus goes
  // back to it, else to the row now in its place, else to Back.
  let touched: { id: string; index: number } | undefined;

  /**
   * A redraw removed the focused control (or a click left the focus nowhere): put the focus on
   * `next`, else on Back, so the keyboard (Esc, Tab) stays in Memory. A focus that is still on
   * screen is left alone.
   */
  function refocus(next?: HTMLElement | null): void {
    const a = document.activeElement;
    if (a !== null && a !== document.body && a.isConnected) return;
    (next ?? els.back).focus({ preventScroll: true });
  }

  const factRows = (): HTMLElement[] => [...els.facts.querySelectorAll<HTMLElement>(".fact-row")];
  function touch(factId: string): void {
    touched = { id: factId, index: factRows().findIndex((r) => r.dataset.factId === factId) };
  }

  const historyView: FeedView = attachFeedView({
    scroller: els.history,
    feed,
    // A state message (loading, locked, down) owns the view: a late load never paints over it.
    canDraw: () => !historyCovered,
    rowActions: (m) => (m.live || m.forgotten ? undefined : buildMessageActions({
      message: m,
      ...(confirming?.key === m.key ? { confirming } : {}),
      now: clock(),
      clock,
      ...(deps.locale === undefined ? {} : { locale: deps.locale }),
      // The focus goes to Cancel, never to the destructive action: a second Enter cannot confirm.
      onAsk: (kind) => { confirming = { key: m.key, kind, busy: false, askedAt: clock() }; redrawAt(m.key, ".msg-cancel"); },
      onCancel: () => {
        const asked = confirming?.kind;
        confirming = undefined;
        redrawAt(m.key, asked === "day" ? ".msg-forget-day" : ".msg-forget");
      },
      onConfirm: (kind) => void forgetFromHistory(m, kind),
    })),
    memoryActions: {
      // Undo of a remember: the fact-forget route; "already gone" counts as undone.
      undo: async (factId) => {
        const r = await forgetFact(deps.api, factId);
        if (r.kind === "unauthorized" || r.kind === "unreachable") applyDownState(r.kind);
        return r.kind === "ok" || r.kind === "stale";
      },
      openFact: (factId) => openFact(factId),
      // A connector action's link: the daemon's open-link route (http(s) only, checked on both sides).
      openLink: (url) => void openLink(deps.api, url),
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.markers === undefined ? {} : { markers: deps.markers }),
    ...(deps.locale === undefined ? {} : { locale: deps.locale }),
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
    els.back.hidden = view === "home" && deps.onExit === undefined;
    els.title.textContent = view === "home" ? "Memory" : (SECTIONS.find((s) => s.id === view)?.title ?? "Memory");
    deps.onView?.(view);
  }

  function stateText(r: FeedLoad | { kind: "unauthorized" | "unreachable" }): string {
    return r.kind === "unauthorized" ? LOCKED : DOWN;
  }

  /** History shows a state message instead of the feed; an open Forget question goes with the rows. */
  function cover(text: string): void {
    renderState(els.history, text);
    historyCovered = true;
    if (confirming?.busy !== true) confirming = undefined;
    if (current === "history") refocus(els.history);
  }

  /** Close an open (not yet confirmed) Forget question; its row is redrawn when History shows. */
  function dropQuestion(): void {
    if (confirming === undefined || confirming.busy) return;
    const key = confirming.key;
    confirming = undefined;
    if (current !== "history") return;
    redrawAt(key);
    refocus(rowOf(key)?.querySelector<HTMLElement>(".msg-forget") ?? els.history);
  }

  async function loadHistory(): Promise<void> {
    const gen = ++loadGen;
    if (!feed.loaded()) cover("Loading…");
    const r = await historyView.refresh();
    if (gen !== loadGen) return;
    if (r.kind !== "ok") { cover(stateText(r)); return; }
    if (historyCovered) { historyCovered = false; historyView.render("bottom"); }
  }

  function rowOf(key: string): HTMLElement | undefined {
    // A run of forgotten messages is one row listing them all (data-keys).
    return [...els.history.querySelectorAll<HTMLElement>(".feed-row")].find((r) => r.dataset.key === key || (r.dataset.keys?.split(" ").includes(key) ?? false));
  }

  /** Redraw History with the row `key` where it was on screen (rows above may have shrunk). */
  function redrawAt(key: string, focus?: string): void {
    const before = rowOf(key)?.getBoundingClientRect().top;
    historyView.render("keep");
    const row = rowOf(key);
    if (before !== undefined && row !== undefined) els.history.scrollTop += row.getBoundingClientRect().top - before;
    // The focused control was redrawn: focus its successor, else the conversation (keyboard users stay here).
    if (focus !== undefined) (row?.querySelector<HTMLElement>(focus) ?? els.history).focus({ preventScroll: true });
  }

  /** Forget one message or its whole local day, then re-read the feed; errors as the fact actions show them. */
  async function forgetFromHistory(m: FeedMessage, kind: ForgetKind): Promise<void> {
    confirming = { key: m.key, kind, busy: true, askedAt: confirming?.askedAt ?? clock() };
    redrawAt(m.key);
    els.history.focus({ preventScroll: true }); // the pressed button is disabled now
    const day = localDayBounds(m.at);
    const r = kind === "message" ? await forgetMessage(deps.api, m.key) : await forgetDay(deps.api, day.from, day.to);
    confirming = undefined;
    if (current !== "history") return; // the user left History; the next open re-reads
    if (r.kind === "unauthorized" || r.kind === "unreachable") { applyDownState(r.kind); return; }
    if (r.kind === "bad_request") { cover(REJECTED); return; }
    const gen = ++loadGen;
    const read = await feed.reread();
    if (gen !== loadGen) return;
    if (read.kind !== "ok") { cover(stateText(read)); return; }
    redrawAt(m.key);
    els.history.focus({ preventScroll: true }); // a forgotten row has no controls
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
    // The row the focus is in now is redrawn below: remember it (a write already did).
    const inRow = document.activeElement instanceof HTMLElement && els.facts.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>(".fact-row") : null;
    if (touched === undefined && inRow?.dataset.factId !== undefined) touch(inRow.dataset.factId);
    if (r.kind !== "ok") { renderState(els.facts, stateText(r)); refocusFact(); return; }
    renderFacts(els.facts, r.data.facts, {
      onForget: (factId) => { touch(factId); void forgetFact(deps.api, factId).then(handleWriteResult); },
      onEditFact: (factId, newText) => { touch(factId); void editFact(deps.api, factId, newText).then(handleWriteResult); },
    });
    showPendingFact();
    refocusFact();
  }

  /** After Facts was redrawn: the touched fact's first control, else the row now in its place, else Back. */
  function refocusFact(): void {
    const t = touched;
    touched = undefined;
    if (t === undefined || current !== "facts") return;
    const rows = factRows();
    const row = rows.find((r) => r.dataset.factId === t.id) ?? rows[t.index];
    refocus(row?.querySelector<HTMLElement>("button:not([disabled])"));
  }

  /** The fact opened from History: marked, in view and focused (a fact that is gone: just Facts). */
  function showPendingFact(): void {
    const id = pendingFact;
    pendingFact = undefined;
    if (id === undefined) return;
    const row = [...els.facts.querySelectorAll<HTMLElement>(".fact-row")].find((r) => r.dataset.factId === id);
    if (row === undefined) return;
    row.classList.add("fact-opened");
    row.tabIndex = -1;
    row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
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
      case "bad_request":  renderState(els.facts, REJECTED); refocusFact(); return;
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
    if (current === "history") cover(msg);
    else if (current === "facts") { renderState(els.facts, msg); touched = undefined; refocus(); }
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

  function openFact(factId: string): void {
    pendingFact = factId;
    open("facts");
  }

  /** Back home; the section row the user came from gets the focus back. */
  function home(): void {
    const left = current;
    loadGen++;
    if (confirming?.busy !== true) confirming = undefined; // never found open and armed on return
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
    dropQuestion(); // a question left open when the window was hidden is not waiting for an Esc
    if (lastLiveness !== undefined && lastLiveness !== "connected") return;
    if (current === "history") void loadHistory();
    else if (current === "facts" && !beingChanged()) void loadFacts({ quiet: true });
  }

  function start(): void {
    renderHome(els.home, SECTIONS, open);
    // The conversation scrolls by keyboard too (arrows, Page Up) once it has the focus.
    els.history.tabIndex = 0;
    els.history.setAttribute("aria-label", "Conversation history");
    els.back.addEventListener("click", () => { if (current !== "home") home(); else deps.onExit?.(); });
    const keys: KeyTarget = deps.keys ?? document;
    keys.addEventListener("keydown", (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      // Esc in a fact's editor belongs to the editor, not the window.
      if (k.target instanceof HTMLElement && k.target.closest("textarea, input") !== null) return;
      if (current === "home") {
        if (deps.onExit === undefined) return;
        k.preventDefault();
        deps.onExit();
        return;
      }
      k.preventDefault();
      // An open Forget question is closed first, wherever the focus is; the next Esc goes home.
      if (current === "history" && confirming !== undefined && !confirming.busy) {
        dropQuestion();
        return;
      }
      home();
    });
    show("home");
  }

  function asking(): boolean {
    // Only a question the user can see counts: an armed button left in a hidden Facts list does not.
    return confirming !== undefined || (current === "facts" && els.facts.querySelector(".act-forget.armed") !== null);
  }

  function dropQuestions(): void {
    dropQuestion();
    for (const b of els.facts.querySelectorAll<HTMLButtonElement>(".act-forget.armed:not([disabled])")) disarmForget(b);
  }

  return { start, open, home, openFact, view: () => current, onLivenessState, onShown, asking, dropQuestions };
}
