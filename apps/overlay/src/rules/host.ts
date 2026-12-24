import type { RuleNotice } from "@agentic/contracts";
import { emitTo, listen } from "@tauri-apps/api/event";
import { background } from "../lifecycle/background.js";
import type { SettingsApiDeps } from "../settings/api.js";
import { EV_CLEAR, EV_RULE_NOTES, EV_RULE_NOTES_GONE, WIDGET_LABEL } from "../widgets/events.js";
import type { WidgetWindow } from "../widgets/window.js";
import { answerRule, loadRules } from "./api.js";
import { createRuleNotes } from "./notes.js";

export interface RuleHostDeps {
  api: SettingsApiDeps;
  palette: HTMLElement;
  paletteOpen(): boolean;
  widget: WidgetWindow;
  widgetInUse(): boolean;
}

export function mountRuleNotes(deps: RuleHostDeps): { check(): Promise<void>; inWidget(): boolean } {
  const shown = new Set<string>();
  let cardsInWidget = false;
  const inPalette = createRuleNotes({ answer: (body) => answerRule(deps.api, body) });
  deps.palette.querySelector(".pl-footer")?.before(inPalette.element);
  background(listen<{ onboarding?: boolean }>(EV_RULE_NOTES_GONE, (event) => {
    cardsInWidget = false;
    if (event.payload?.onboarding !== true && !deps.widgetInUse()) deps.widget.hide().catch(() => {});
  }), "rules/host");

  async function showInWidget(notices: RuleNotice[]): Promise<void> {
    if (!deps.widgetInUse()) await emitTo(WIDGET_LABEL, EV_CLEAR);
    cardsInWidget = true;
    await emitTo(WIDGET_LABEL, EV_RULE_NOTES, { notices });
    await deps.widget.show();
  }

  return {
    inWidget: () => cardsInWidget,
    async check() {
      const r = await loadRules(deps.api);
      if (r.kind !== "ok") return;
      const fresh = r.view.notices.filter((n) => !shown.has(n.id));
      if (fresh.length === 0) return;
      for (const n of fresh) shown.add(n.id);
      if (deps.paletteOpen()) inPalette.add(fresh);
      else await showInWidget(fresh).catch(() => {});
    },
  };
}
