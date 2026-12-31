import { background } from "../lifecycle/background.js";
import { disarmForgets, isArmed } from "./actions.js";
import { fetchFacts } from "./memory-api.js";
import { editFact, forgetFact, type WriteResult } from "./memory-write.js";
import { renderFacts, renderState } from "./render.js";
import { downText, REJECTED, type Section, type SectionDeps } from "./section.js";

const FACT_GONE = "That fact was changed or deleted later.";

export interface FactsSection extends Section {
  pointTo(factId: string): void;
}

export function createFactsSection({ api, root, refocus, down }: SectionDeps): FactsSection {
  let onScreen = false;
  let gen = 0;
  let pending: string | undefined;
  let touched: { id: string; index: number } | undefined;

  const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(".fact-row")];
  const rowOf = (factId: string): HTMLElement | undefined => rows().find((r) => r.dataset.factId === factId);
  const beingChanged = (): boolean => root.querySelector("textarea") !== null || isArmed(root);
  function touch(factId: string): void {
    touched = { id: factId, index: rows().findIndex((r) => r.dataset.factId === factId) };
  }

  async function load(opts: { quiet?: boolean; force?: boolean } = {}): Promise<void> {
    const mine = ++gen;
    if (opts.quiet !== true) renderState(root, "Loading…");
    const r = await fetchFacts(api);
    if (mine !== gen) return;
    if (opts.quiet === true && opts.force !== true && beingChanged()) return;
    const inRow = document.activeElement instanceof HTMLElement && root.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>(".fact-row") : null;
    if (touched === undefined && inRow?.dataset.factId !== undefined) touch(inRow.dataset.factId);
    if (r.kind !== "ok") { renderState(root, downText(r.kind)); refocusRow(); return; }
    renderFacts(root, r.data.facts, {
      onForget: (factId) => { touch(factId); background(forgetFact(api, factId).then(written), "memory/facts-section"); },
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
    showPending();
    refocusRow();
  }

  function refocusRow(): void {
    const t = touched;
    touched = undefined;
    if (t === undefined || !onScreen) return;
    const row = rowOf(t.id) ?? rows()[t.index];
    refocus(row?.querySelector<HTMLElement>("button:not([disabled])"));
  }

  function showGone(): void {
    const note = document.createElement("p");
    note.className = "mem-banner";
    note.setAttribute("role", "status");
    note.textContent = FACT_GONE;
    root.prepend(note);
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

  function written(r: WriteResult): void {
    if (!onScreen) return;
    switch (r.kind) {
      case "ok":
      case "stale":
        background(load({ quiet: true, force: true }), "memory/facts-section"); return;
      case "unauthorized":
      case "unreachable":
        down(r.kind); return;
      case "bad_request":
        renderState(root, REJECTED); refocusRow(); return;
    }
  }

  return {
    pointTo(factId): void { pending = factId; },
    open(): void {
      onScreen = true;
      background(load(), "memory/facts-section");
    },
    refresh(quiet): void {
      if (!quiet || !beingChanged()) background(load({ quiet }), "memory/facts-section");
    },
    cover(text): void {
      gen++;
      renderState(root, text);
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
