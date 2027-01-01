import type { DataCondition, ServiceTerms } from "@agentic/contracts";
import { badge, button, tooltip, type TooltipPoint } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { badgeOf, dataSentence, termsNote } from "./data-notice.js";
import { h } from "./dom.js";
import type { ServiceState } from "./remote-models.js";

export interface DataLineOf {
  id: string;
  label: string;
  terms: ServiceTerms | undefined;
  condition: DataCondition | undefined;
  state: ServiceState;
  more?: readonly TooltipPoint[];
  onSent?: (() => void) | undefined;
  api: SettingsApiDeps;
}

interface Shown {
  badge: string;
  line: string;
  points: readonly TooltipPoint[];
}

function shownOf({ label, terms, condition, state }: DataLineOf): Shown {
  const kept = badgeOf({ condition, account: undefined }, state);
  if (condition !== undefined && kept !== "") {
    return { badge: kept, line: state.retention === "kept" ? "Leave personal data out" : `${condition.company} doesn't save what you send`, points: [{ title: kept, text: dataSentence(condition, state) }] };
  }
  if (terms?.brief !== undefined) return terms.brief;
  if (terms !== undefined) return { badge: "Read its data terms", line: "", points: [{ title: "Data terms", text: terms.text }] };
  if (condition !== undefined) return { badge: "Depends on a setting", line: "Leave personal data out", points: [{ title: condition.setting, text: dataSentence(condition, state) }] };
  return { badge: "Terms not checked", line: "Engine hasn't read its data terms", points: [{ title: "Terms not checked", text: `Engine can't say what ${label} keeps or who reads it. Look in its own terms before you send anything personal.` }] };
}

export function dataLine(of: DataLineOf): HTMLElement {
  const shown = shownOf(of);
  const { id, label, terms, more = [], onSent, api } = of;
  const sent = onSent === undefined ? null : button("What is sent", { kind: "link", onClick: onSent, attrs: { name: `sent ${id}`, "aria-label": `What is sent to ${label}` } });
  return h("div", { className: "sv-data", attrs: { "data-terms": id, "data-tip-row": "" } }, [
    h("span", { className: "field-text" }, [
      tooltip(badge(shown.badge, { className: "sv-badge" }), { about: `${label} and your data`, points: [...more, ...shown.points] }),
      shown.line === "" ? null : h("span", { className: "hint", text: shown.line }),
      sent === null && terms !== undefined ? termsNote({ ...terms, label }, api) : null,
    ]),
    sent,
  ]);
}
