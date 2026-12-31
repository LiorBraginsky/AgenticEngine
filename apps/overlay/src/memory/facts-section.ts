import { background } from "../lifecycle/background.js";
import { el, plain, textField } from "../ui/index.js";
import { disarmForgets, forgetRefused, isArmed } from "./actions.js";
import { fetchFacts } from "./memory-api.js";
import { editFact, forgetFact, type WriteResult } from "./memory-write.js";
import { renderFacts, renderState } from "./render.js";
import { downText, type Section, type SectionDeps } from "./section.js";
import type { DistilledFactView } from "./types.js";

const NOT_FORGOTTEN = "Engine did not forget this. It is still in the list.";
const FACT_GONE = "That fact was changed or deleted later.";

export interface FactsSection extends Section {
  pointTo(factId: string): void;
}

export function createFactsSection({ api, root, refocus, down }: SectionDeps): FactsSection {
  let onScreen = false;
  let gen = 0;
  let pending: string | undefined;
  let touched: { id: string; index: number } | undefined;
  let known: readonly DistilledFactView[] = [];

  const find = textField({ value: "", type: "search", placeholder: "Find a fact", label: "Find a fact", onInput: filter });
  find.classList.add("fact-find");
  find.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing || find.value === "") return;
    e.preventDefault();
    e.stopPropagation();
    find.value = "";
    filter();
  });
  const list = el("div");
  const none = el("p", "fact-none");
  none.setAttribute("role", "status");
  root.replaceChildren(find, list, none);
  offerFind(false);

  const rows = (): HTMLElement[] => [...list.querySelectorAll<HTMLElement>(".fact-row:not([hidden])")];
  const rowOf = (factId: string): HTMLElement | undefined => rows().find((r) => r.dataset.factId === factId);
  const beingChanged = (): boolean => root.querySelector("textarea") !== null || isArmed(root);
  function touch(factId: string): void {
    touched = { id: factId, index: rows().findIndex((r) => r.dataset.factId === factId) };
  }

  function offerFind(on: boolean): void {
    const lost = !on && document.activeElement === find;
    find.hidden = !on;
    if (!on) none.textContent = "";
    if (lost) { find.blur(); refocus(); }
  }

  function say(text: string): void {
    offerFind(false);
    renderState(list, text);
  }

  function filter(): void {
    const typed = plain(find.value).split(/\s+/).filter((w) => w !== "");
    const fits = new Set(known.filter((f) => typed.every((w) => plain(f.fact).includes(w))).map((f) => f.id));
    for (const row of list.querySelectorAll<HTMLElement>(".fact-row")) {
      row.hidden = !fits.has(row.dataset.factId ?? "") && row.querySelector("textarea") === null;
      if (row.hidden) disarmForgets(row);
    }
    none.textContent = known.length > 0 && fits.size === 0 ? `No fact with “${find.value.trim()}”.` : "";
  }

  async function load(opts: { quiet?: boolean; force?: boolean } = {}): Promise<void> {
    const mine = ++gen;
    if (opts.quiet !== true) say("Loading…");
    const r = await fetchFacts(api);
    if (mine !== gen) return;
    if (opts.quiet === true && opts.force !== true && beingChanged()) return;
    const inRow = document.activeElement instanceof HTMLElement && root.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>(".fact-row") : null;
    if (touched === undefined && inRow?.dataset.factId !== undefined) touch(inRow.dataset.factId);
    if (r.kind !== "ok") { say(downText(r.kind)); refocusRow(); return; }
    known = r.data.facts;
    offerFind(known.length > 0);
    renderFacts(list, known, {
      onForget: (factId) => { touch(factId); background(forgetFact(api, factId).then((w) => { if (w.kind === "bad_request") notForgotten(factId); else written(w); }), "memory/facts-section"); },
      onEditFact: (factId, newText, refused) => {
        touch(factId);
        background(editFact(api, factId, newText).then((w) => {
          if (w.kind !== "bad_request") { written(w); return; }
          touched = undefined;
          refused();
          if (onScreen) refocus(rowOf(factId)?.querySelector("textarea"));
        }), "memory/facts-section");
      },
    });
    filter();
    showPending();
    refocusRow();
  }

  function refocusRow(): void {
    const t = touched;
    touched = undefined;
    if (t === undefined || !onScreen) return;
    const row = rowOf(t.id) ?? rows()[t.index];
    refocus(row?.querySelector<HTMLElement>("button:not([disabled])") ?? (find.hidden ? undefined : find));
  }

  function showGone(): void {
    const note = document.createElement("p");
    note.className = "mem-banner";
    note.setAttribute("role", "status");
    note.textContent = FACT_GONE;
    list.prepend(note);
    root.scrollTop = 0;
  }

  function showPending(): void {
    const id = pending;
    pending = undefined;
    if (id === undefined) return;
    const row = rowOf(id);
    if (row === undefined) { showGone(); return; }
    row.classList.add("fact-opened");
    row.tabIndex = -1;
    row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
  }

  function notForgotten(factId: string): void {
    touched = undefined;
    const row = [...list.querySelectorAll<HTMLElement>(".fact-row")].find((r) => r.dataset.factId === factId);
    const words = row?.querySelector(".fact-words");
    const forget = row?.querySelector<HTMLButtonElement>(".act-forget");
    if (!onScreen || !words || !forget) return;
    forgetRefused(forget, words, NOT_FORGOTTEN);
    refocus(forget);
  }

  function written(r: Exclude<WriteResult, { kind: "bad_request" }>): void {
    if (!onScreen) return;
    switch (r.kind) {
      case "ok":
      case "stale":
        background(load({ quiet: true, force: true }), "memory/facts-section"); return;
      case "unauthorized":
      case "unreachable":
        down(r.kind); return;
    }
  }

  return {
    pointTo(factId): void { pending = factId; },
    open(): void {
      onScreen = true;
      find.value = "";
      background(load(), "memory/facts-section");
    },
    refresh(quiet): void {
      if (!quiet || !beingChanged()) background(load({ quiet }), "memory/facts-section");
    },
    cover(text): void {
      gen++;
      say(text);
      touched = undefined;
      refocus();
    },
    leave(): void {
      onScreen = false;
      gen++;
    },
    asking: () => isArmed(root),
    dropQuestions: () => disarmForgets(root),
  };
}
