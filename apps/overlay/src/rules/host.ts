import type { RuleNotice } from "@agentic/contracts";
import { emitTo, listen } from "@tauri-apps/api/event";
import { background } from "../lifecycle/background.js";
import { loadVoiceModels, requestVoiceDownload, type SettingsApiDeps } from "../settings/api.js";
import { createFallbackCard } from "../voice/fallback.js";
import { EV_CLEAR, EV_RULE_NOTES, EV_RULE_NOTES_GONE, EV_VOICE_FALLBACK, WIDGET_LABEL } from "../widgets/events.js";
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

export function mountRuleNotes(deps: RuleHostDeps): { check(): Promise<void>; voiceFallback(model: string): Promise<void>; inWidget(): boolean } {
  const shown = new Set<string>();
  let cardsInWidget = false;
  const inPalette = createRuleNotes({ answer: (body) => answerRule(deps.api, body) });
  deps.palette.querySelector(".pl-footer")?.before(inPalette.element);
  background(listen<{ onboarding?: boolean }>(EV_RULE_NOTES_GONE, (event) => {
    cardsInWidget = false;
    if (event.payload?.onboarding !== true && !deps.widgetInUse()) deps.widget.hide().catch(() => {});
  }), "rules/host");

  async function showInWidget(event: string, payload: { notices: RuleNotice[] } | { model: string }): Promise<void> {
    if (!deps.widgetInUse()) await emitTo(WIDGET_LABEL, EV_CLEAR);
    cardsInWidget = true;
    await emitTo(WIDGET_LABEL, event, payload);
    await deps.widget.show();
  }

  return {
    async voiceFallback(model) {
      if (!deps.paletteOpen()) return showInWidget(EV_VOICE_FALLBACK, { model }).catch(() => {});
      await inPalette.addCard(model, (leave) => createFallbackCard(model, {
        load: () => loadVoiceModels(deps.api),
        retry: (m) => requestVoiceDownload(deps.api, m),
        leave,
        onChange: () => {},
      }));
    },
    inWidget: () => cardsInWidget,
    async check() {
      const r = await loadRules(deps.api);
      if (r.kind !== "ok") return;
      const fresh = r.view.notices.filter((n) => n.kind === "change" || !shown.has(n.id));
      for (const n of fresh) shown.add(n.id);
      const here = deps.paletteOpen() ? fresh : [];
      const there = deps.paletteOpen() ? [] : fresh;
      inPalette.add(here);
      if (there.length > 0) await showInWidget(EV_RULE_NOTES, { notices: there }).catch(() => {});
      else if (cardsInWidget) await emitTo(WIDGET_LABEL, EV_RULE_NOTES, { notices: there }).catch(() => {});
    },
  };
}
