import { segments } from "../ui/ds.js";
import { portrait } from "../presence/portrait.js";
import { parsePresencePref } from "../presence/prefs.js";
import { lookOf, nameOfLook } from "../presence/presets.js";
import { pressRow } from "../ui/index.js";
import { choice, row, section, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { DEFAULT_APPEARANCE, PILL_STYLES, THEMES, parseAppearance, type AppearancePref, type PillStyle, type Theme } from "../appearance/prefs.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const THEME_LABELS: Record<Theme, string> = { system: "Like macOS", light: "Light", dark: "Dark" };
const STYLE_LABELS: Record<PillStyle, string> = { captions: "Two lines", compact: "One line" };

export function editAppearance(cb: Pick<Callbacks, "edit">, mutate: (a: AppearancePref) => void): void {
  cb.edit((d) => {
    const a = parseAppearance(d.appearance ?? DEFAULT_APPEARANCE);
    mutate(a);
    d.appearance = a;
  });
}

export function themeRow(cb: Pick<Callbacks, "edit">): { el: HTMLElement; show(theme: Theme): void } {
  const picks = segments(nameOf("theme"), THEMES.map((value) => ({ value, label: THEME_LABELS[value] })), (theme) =>
    editAppearance(cb, (a) => { a.theme = theme; }), "theme");
  return { el: row("theme", picks.el), show: picks.show };
}

function presenceRow(draft: EngineSettings, cb: Pick<Callbacks, "open">): HTMLElement {
  const look = lookOf(parsePresencePref(draft.presence));
  return setting("presence", pressRow({
    look: "door",
    title: nameOf("presence"),
    sub: nameOfLook(look),
    lead: portrait(look),
    onClick: () => cb.open?.("presence"),
  }));
}

export function pillSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const { pill } = parseAppearance(draft.appearance);
  const styles = view.catalog.pillStyles ?? [...PILL_STYLES];
  const style = choice("pill-style", "Pill text", styles.map((s) => ({ value: s, label: STYLE_LABELS[s] })), pill.style, (v) =>
    editAppearance(cb, (a) => { a.pill.style = v; }),
  );
  return section("pill", "Orb and voice pill", [
    presenceRow(draft, cb),
    row("pill-text", style, "What you say and what Engine answers.", "Pill text"),
  ]);
}
