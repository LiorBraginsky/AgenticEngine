import type { DataBrief, DataCondition, ServiceTerms } from "@agentic/contracts";
import { badge, button, tooltip, type TooltipPoint } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { badgeOf, dataConditionOf, dataSentence, termsNote } from "./data-notice.js";
import { h } from "./dom.js";
import type { Known } from "./one-key.js";
import type { ServiceState } from "./remote-models.js";
import { isVoicePage, planTerms, planUse, serviceIn, termsOf, voiceServiceAt, type PlanUse } from "./service-offer.js";

export interface DataLineOf {
  id: string;
  label: string;
  terms: ServiceTerms | undefined;
  condition: DataCondition | undefined;
  state: ServiceState;
  plan?: PlanUse;
  isRead?: boolean;
  more?: readonly TooltipPoint[];
  onSent?: (() => void) | undefined;
  api: SettingsApiDeps;
}

type KeyTermsOf = Pick<DataLineOf, "label" | "terms" | "condition" | "state">;
type ShownOf = KeyTermsOf & Pick<DataLineOf, "plan" | "isRead">;

function keyShown({ label, terms, condition, state }: KeyTermsOf): DataBrief {
  const kept = badgeOf({ condition, account: undefined }, state);
  if (condition !== undefined && kept !== "") {
    return { badge: kept, line: state.retention === "kept" ? "Leave personal data out" : `${condition.company} doesn't save what you send`, points: [{ title: kept, text: dataSentence(condition, state) }] };
  }
  if (terms?.brief !== undefined) return terms.brief;
  if (terms !== undefined) return { badge: "Read its data terms", line: "", points: [{ title: "Data terms", text: terms.text }] };
  if (condition !== undefined) return { badge: "Depends on a setting", line: "Leave personal data out", points: [{ title: condition.setting, text: dataSentence(condition, state) }] };
  return { badge: "Terms not checked", line: "Engine hasn't read its data terms", points: [{ title: "Terms not checked", text: `Engine can't say what ${label} keeps or who reads it. Look in its own terms before you send anything personal.` }] };
}

function shownOf(of: ShownOf): DataBrief | undefined {
  const { label, terms, condition, plan = "none", isRead = true } = of;
  const byKey = !isRead && terms === undefined && condition === undefined ? undefined : keyShown(of);
  const ofPlan = { title: "Your plan", text: planTerms(label) };
  if (plan === "none") return byKey;
  if (plan === "alone") return { badge: "Terms not checked", line: "Engine hasn't read your plan's terms", points: [ofPlan] };
  return { badge: "Plan terms not checked", line: byKey === undefined ? "" : "Your key has its own terms", points: [ofPlan, ...(byKey?.points ?? []).map((p) => ({ title: `With your key: ${p.title}`, text: p.text }))] };
}

export function dataOf(k: Known, id: string, state: ServiceState, isRead: boolean): ShownOf | undefined {
  const { view } = k;
  const { name: label } = serviceIn(k, id);
  if (isVoicePage(k, id)) {
    const service = voiceServiceAt(k, id);
    return service === undefined ? undefined : { label, terms: service.custom === true ? undefined : service.terms, condition: undefined, state, isRead: service.custom !== true };
  }
  if (!view.catalog.providers.some((p) => p.keyProvider === id)) return undefined;
  return { label, terms: termsOf(k, id), condition: dataConditionOf(view, id), state, plan: planUse(view, id), isRead };
}

export const dataBadge = (of: ShownOf | undefined): string => (of === undefined ? "" : shownOf(of)?.badge ?? "");

export const knownBadge = (of: KeyTermsOf): string => (of.terms?.brief === undefined && badgeOf({ condition: of.condition, account: undefined }, of.state) === "" ? "" : keyShown(of).badge);

export function dataLine(of: DataLineOf): HTMLElement {
  const shown = shownOf(of);
  const { id, label, terms, more = [], onSent, api } = of;
  const sent = onSent === undefined ? null : button("What is sent", { kind: "link", onClick: onSent, attrs: { name: `sent ${id}`, "aria-label": `What is sent to ${label}` } });
  return h("div", { className: "sv-data", attrs: { "data-terms": id, "data-tip-row": "" } }, [
    h("span", { className: "field-text" }, shown === undefined ? [] : [
      tooltip(badge(shown.badge, { className: "sv-badge" }), { about: `${label} and your data`, points: [...more, ...shown.points] }),
      shown.line === "" ? null : h("span", { className: "hint", text: shown.line }),
      sent === null && terms !== undefined ? termsNote({ ...terms, label }, api) : null,
    ]),
    sent,
  ]);
}
