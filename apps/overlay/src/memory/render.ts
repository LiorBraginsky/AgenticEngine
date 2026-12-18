/**
 * render — DOM builders for the Memory window's Facts section and its honest states.
 * XSS discipline: all API-derived strings via textContent/createElement — NEVER innerHTML.
 */
import type { DistilledFactView } from "./types.js";
import { shouldShowExpiry, shouldShowConfidence, formatTs } from "./fact-view.js";
import { buildForgetControl, buildEditControl } from "./actions.js";

export interface FactActions {
  /** A "release the reference" Forget control per fact → POST /memory/forget (durable delete). */
  onForget?: (factId: string) => void;
  /** Inline Edit on a fact row → POST /memory/edit {target_type:"fact"} ("correct what it remembers"). */
  onEditFact?: (factId: string, newText: string) => void;
}

export const NO_FACTS = "Engine does not know any facts about you yet.";

/** Honest per-view state (empty / locked / daemon-down). */
export function renderState(el: HTMLElement, message: string, tag: keyof HTMLElementTagNameMap = "p"): void {
  const p = document.createElement(tag);
  p.className = "empty";
  p.textContent = message;
  el.replaceChildren(p);
}

function div(cls: string, text?: string): HTMLDivElement {
  const d = document.createElement("div");
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
}

export function renderFacts(el: HTMLElement, facts: DistilledFactView[], actions?: FactActions): void {
  if (facts.length === 0) { renderState(el, NO_FACTS); return; }
  const list = div("fact-list");
  for (const f of facts) {
    const row = div("fact-row");
    row.dataset.factId = f.id;
    const factEl = div("fact-text", f.fact || "");
    // Data-driven "yours" badge (the fact's own authored_by; survives a restart).
    if (f.authored_by === "human") {
      const badge = document.createElement("span");
      badge.className = "human-badge";
      badge.textContent = "yours";
      factEl.appendChild(badge);
    }
    row.appendChild(factEl);

    // Expiry / confidence — SHOWN ONLY WHEN NON-DEFAULT (spec ruling 2026-07-02).
    if (shouldShowExpiry(f)) row.appendChild(div("fact-meta fact-expiry", `expires: ${formatTs(f.expiry)}`));
    if (shouldShowConfidence(f)) row.appendChild(div("fact-meta fact-confidence", `confidence: ${f.confidence}`));

    const acts = div("fact-actions");
    if (actions?.onEditFact) {
      const onEditFact = actions.onEditFact;
      acts.appendChild(buildEditControl(f.fact || "", (newText) => onEditFact(f.id, newText)));
    }
    if (actions?.onForget) {
      const onForget = actions.onForget;
      acts.appendChild(buildForgetControl(() => onForget(f.id)));
    }
    if (acts.childElementCount > 0) row.appendChild(acts);
    list.appendChild(row);
  }
  el.replaceChildren(list);
}
