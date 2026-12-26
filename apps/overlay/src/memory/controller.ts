import type { ShellState } from "../memory-liveness.js";
import type { ConversationFeed, FeedLoad } from "../conversation/feed.js";
import { attachFeedView, type FeedView } from "../conversation/feed-view.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createDaemonFeed } from "../conversation/daemon-feed.js";
import { openLink } from "../connectors/connectors-api.js";
import { fetchFacts, fetchNow, type MemoryApiDeps } from "./memory-api.js";
import { renderFacts, renderState } from "./render.js";
import { renderNow } from "./now-view.js";
import { forgetFact, editFact, removeNowLine, type WriteResult } from "./memory-write.js";
import { disarmForget } from "./actions.js";
import { SECTIONS, renderHome, type SectionId } from "./sections.js";
import { background } from "../lifecycle/background.js";

export interface MemoryControllerEls {
  title: HTMLElement;
  back: HTMLElement;
  home: HTMLElement;
  now: HTMLElement;
  history: HTMLElement;
  facts: HTMLElement;
}
export interface MemoryControllerDeps {
  api: MemoryApiDeps;
  els: MemoryControllerEls;
  feed?: ConversationFeed;
  markers?: FeedMarkers;
  keys?: KeyTarget;
  onExit?: () => void;
  onView?: (view: MemoryView) => void;
  now?: () => number;
  locale?: string | readonly string[];
}
export type MemoryView = "home" | SectionId;
export interface KeyTarget {
  addEventListener(type: "keydown", listener: (e: KeyboardEvent) => void): void;
}
export interface MemoryController {
  start(): void;
  open(section: SectionId): void;
  home(): void;
  openFact(factId: string): void;
  view(): MemoryView;
  onLivenessState(state: ShellState): void;
  onShown(): void;
  asking(): boolean;
  dropQuestions(): void;
}

const LOCKED = "🔒 Token rejected — the engine did not accept this token.";
const DOWN = "Daemon unreachable — is the engine running?";
const REJECTED = "Action rejected by the engine — please refresh and retry.";
const FACT_GONE = "That fact was changed or deleted later.";
const NOTHING_SAID = "Nothing said yet. What you and Engine say shows here.";

export function createMemoryController(deps: MemoryControllerDeps): MemoryController {
  const { els } = deps;
  const feed = deps.feed ?? createDaemonFeed(deps.api);
  let current: MemoryView = "home";
  let lastLiveness: ShellState | undefined;
  let loadGen = 0;
  let historyCovered = true;
  let pendingFact: string | undefined;
  let touched: { id: string; index: number } | undefined;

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
    canDraw: () => !historyCovered,
    memoryActions: {
      undo: async (factId) => {
        const r = await forgetFact(deps.api, factId);
        if (r.kind === "unauthorized" || r.kind === "unreachable") applyDownState(r.kind);
        return r.kind === "ok" || r.kind === "stale";
      },
      openFact: (factId) => openFact(factId),
      openLink: (url) => background(openLink(deps.api, url), "memory/controller"),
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
    els.now.hidden = view !== "now";
    els.history.hidden = view !== "history";
    els.facts.hidden = view !== "facts";
    els.back.hidden = view === "home" && deps.onExit === undefined;
    els.title.textContent = view === "home" ? "Memory" : (SECTIONS.find((s) => s.id === view)?.title ?? "Memory");
    deps.onView?.(view);
  }

  function stateText(r: FeedLoad | { kind: "unauthorized" | "unreachable" }): string {
    return r.kind === "unauthorized" ? LOCKED : DOWN;
  }

  function cover(text: string): void {
    renderState(els.history, text);
    historyCovered = true;
    if (current === "history") refocus(els.history);
  }

  async function loadHistory(): Promise<void> {
    const gen = ++loadGen;
    if (!feed.loaded()) cover("Loading…");
    const r = await historyView.refresh();
    if (gen !== loadGen) return;
    if (r.kind !== "ok") { cover(stateText(r)); return; }
    if (historyCovered) { historyCovered = false; historyView.render("bottom"); }
  }

  function beingChanged(): boolean {
    return els.facts.querySelector("textarea, .armed") !== null;
  }

  async function loadFacts(opts: { quiet?: boolean; force?: boolean } = {}): Promise<void> {
    const gen = ++loadGen;
    if (opts.quiet !== true) renderState(els.facts, "Loading…");
    const r = await fetchFacts(deps.api);
    if (gen !== loadGen) return;
    if (opts.quiet === true && opts.force !== true && beingChanged()) return;
    const inRow = document.activeElement instanceof HTMLElement && els.facts.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>(".fact-row") : null;
    if (touched === undefined && inRow?.dataset.factId !== undefined) touch(inRow.dataset.factId);
    if (r.kind !== "ok") { renderState(els.facts, stateText(r)); refocusFact(); return; }
    renderFacts(els.facts, r.data.facts, {
      onForget: (factId) => { touch(factId); background(forgetFact(deps.api, factId).then(handleWriteResult), "memory/controller"); },
      onEditFact: (factId, newText, refused) => {
        touch(factId);
        background(editFact(deps.api, factId, newText).then((r) => {
          if (r.kind !== "bad_request") { handleWriteResult(r); return; }
          touched = undefined;
          refused();
          if (current === "facts") refocus(factRows().find((row) => row.dataset.factId === factId)?.querySelector("textarea"));
        }), "memory/controller");
      },
    });
    showPendingFact();
    refocusFact();
  }

  async function loadNow(opts: { quiet?: boolean; index?: number } = {}): Promise<void> {
    const gen = ++loadGen;
    if (opts.quiet !== true) renderState(els.now, "Loading…");
    const r = await fetchNow(deps.api);
    if (gen !== loadGen || (opts.index === undefined && opts.quiet === true && els.now.querySelector(".armed") !== null)) return;
    if (r.kind !== "ok") { renderState(els.now, stateText(r)); refocus(); return; }
    const rows = (): HTMLElement[] => [...els.now.querySelectorAll<HTMLElement>("[data-line-id]")];
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>("[data-line-id]") : null;
    const index = opts.index ?? (focused === null ? -1 : rows().indexOf(focused));
    const labelOf = (l?: HTMLElement | null): string | null | undefined => l?.querySelector(".ds-row-label")?.textContent;
    const asked = els.now.querySelector(".act-forget.armed:not([disabled])")?.closest<HTMLElement>("[data-line-id]");
    renderNow(els.now, r.data, (lineId, text) => background(removeLine(lineId, text), "memory/controller"), deps.locale);
    const askedAgain = rows().find((l) => l.dataset.lineId === asked?.dataset.lineId && labelOf(l) === labelOf(asked));
    askedAgain?.querySelector("button")?.click();
    const same = rows().find((l) => l.dataset.lineId === focused?.dataset.lineId);
    if (index >= 0 && current === "now") refocus((same ?? rows()[index] ?? rows().at(-1))?.querySelector("button"));
  }

  async function removeLine(lineId: string, text: string): Promise<void> {
    const index = [...els.now.querySelectorAll<HTMLElement>("[data-line-id]")].findIndex((l) => l.dataset.lineId === lineId);
    const r = await removeNowLine(deps.api, lineId, text);
    if (current !== "now") return;
    if (r.kind === "ok" || r.kind === "stale") await loadNow({ quiet: true, index });
    else if (r.kind === "bad_request") { renderState(els.now, REJECTED); refocus(); }
    else applyDownState(r.kind);
  }

  function refocusFact(): void {
    const t = touched;
    touched = undefined;
    if (t === undefined || current !== "facts") return;
    const rows = factRows();
    const row = rows.find((r) => r.dataset.factId === t.id) ?? rows[t.index];
    refocus(row?.querySelector<HTMLElement>("button:not([disabled])"));
  }

  function showFactGone(): void {
    const note = document.createElement("p");
    note.className = "mem-banner";
    note.setAttribute("role", "status");
    note.textContent = FACT_GONE;
    els.facts.prepend(note);
    els.facts.scrollTop = 0;
  }

  function showPendingFact(): void {
    const id = pendingFact;
    pendingFact = undefined;
    if (id === undefined) return;
    const row = [...els.facts.querySelectorAll<HTMLElement>(".fact-row")].find((r) => r.dataset.factId === id);
    if (row === undefined) { showFactGone(); return; }
    row.classList.add("fact-opened");
    row.tabIndex = -1;
    row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
  }

  function handleWriteResult(r: WriteResult): void {
    if (current !== "facts") return;
    switch (r.kind) {
      case "ok":
      case "stale":
        background(loadFacts({ quiet: true, force: true }), "memory/controller"); return;
      case "unauthorized": applyDownState("unauthorized"); return;
      case "unreachable":  applyDownState("unreachable"); return;
      case "bad_request":  renderState(els.facts, REJECTED); refocusFact(); return;
    }
  }

  function refreshCurrent(): void {
    if (current === "history") background(loadHistory(), "memory/controller");
    else if (current === "facts") background(loadFacts(), "memory/controller");
    else if (current === "now") background(loadNow(), "memory/controller");
  }

  function applyDownState(state: ShellState): void {
    loadGen++;
    lastLiveness = state;
    const msg = state === "unauthorized" ? LOCKED : DOWN;
    if (current === "history") cover(msg);
    else if (current === "facts") { renderState(els.facts, msg); touched = undefined; refocus(); }
    else if (current === "now") { renderState(els.now, msg); refocus(); }
  }

  function open(section: SectionId): void {
    show(section);
    els.back.focus();
    if (section === "history") {
      if (feed.loaded() && !historyCovered) historyView.render("bottom");
      background(loadHistory(), "memory/controller");
    } else {
      background(section === "now" ? loadNow() : loadFacts(), "memory/controller");
    }
  }

  function openFact(factId: string): void {
    pendingFact = factId;
    open("facts");
  }

  function home(): void {
    const left = current;
    loadGen++;
    show("home");
    if (left !== "home") els.home.querySelector<HTMLElement>(`[data-section="${left}"]`)?.focus();
  }

  function onLivenessState(state: ShellState): void {
    const prev = lastLiveness;
    lastLiveness = state;
    if (prev === state) return;
    if (state === "connected") {
      if (prev !== undefined) refreshCurrent();
      return;
    }
    applyDownState(state);
  }

  function onShown(): void {
    if (lastLiveness !== undefined && lastLiveness !== "connected") return;
    if (current === "history") background(loadHistory(), "memory/controller");
    else if (current === "facts" && !beingChanged()) background(loadFacts({ quiet: true }), "memory/controller");
    else if (current === "now" && els.now.querySelector(".armed") === null) background(loadNow({ quiet: true }), "memory/controller");
  }

  function start(): void {
    renderHome(els.home, SECTIONS, open);
    els.history.tabIndex = 0;
    els.history.setAttribute("aria-label", "Conversation history");
    els.back.addEventListener("click", () => { if (current !== "home") home(); else deps.onExit?.(); });
    const keys: KeyTarget = deps.keys ?? document;
    keys.addEventListener("keydown", (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      if (k.target instanceof HTMLElement && k.target.closest("textarea, input") !== null) return;
      if (current === "home") {
        if (deps.onExit === undefined) return;
        k.preventDefault();
        deps.onExit();
        return;
      }
      k.preventDefault();
      home();
    });
    show("home");
  }

  function asking(): boolean {
    const open = current === "facts" ? els.facts : current === "now" ? els.now : undefined;
    return (open?.querySelector(".act-forget.armed") ?? null) !== null;
  }

  function dropQuestions(): void {
    for (const el of [els.facts, els.now]) for (const b of el.querySelectorAll<HTMLButtonElement>(".act-forget.armed:not([disabled])")) disarmForget(b);
  }

  return { start, open, home, openFact, view: () => current, onLivenessState, onShown, asking, dropQuestions };
}
