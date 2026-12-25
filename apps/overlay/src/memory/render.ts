import type { DistilledFactView } from "./types.js";
import { shouldShowExpiry, shouldShowConfidence, formatTs } from "./fact-view.js";
import { freeText } from "../ui/ds.js";
import { buildForgetControl, buildEditControl } from "./actions.js";

export interface FactActions {
  onForget?: (factId: string) => void;
  onEditFact?: (factId: string, newText: string, refused: () => void) => void;
}

export const NO_FACTS = "Engine does not know any facts about you yet.";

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
    const factEl = freeText(div("fact-text", f.fact || ""));
    if (f.authored_by === "human") {
      const badge = document.createElement("span");
      badge.className = "human-badge";
      badge.textContent = "yours";
      factEl.appendChild(badge);
    }
    row.appendChild(factEl);

    if (shouldShowExpiry(f)) row.appendChild(div("fact-meta fact-expiry", `expires: ${formatTs(f.expiry)}`));
    if (shouldShowConfidence(f)) row.appendChild(div("fact-meta fact-confidence", `confidence: ${f.confidence}`));

    const acts = div("fact-actions");
    if (actions?.onEditFact) {
      const onEditFact = actions.onEditFact;
      acts.appendChild(buildEditControl(f.fact || "", (newText, refused) => onEditFact(f.id, newText, refused)));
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
