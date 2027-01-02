import { segments } from "../ui/ds.js";
import { portrait } from "../presence/portrait.js";
import { parsePresencePref } from "../presence/prefs.js";
import { lookOf, nameOfLook } from "../presence/presets.js";
import { pressRow } from "../ui/index.js";
import { row, section, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { DEFAULT_APPEARANCE, THEMES, parseAppearance, type AppearancePref, type Theme } from "../appearance/prefs.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const THEME_LABELS: Record<Theme, string> = { system: "Like macOS", light: "Light", dark: "Dark" };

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

export function pillSection(draft: EngineSettings, cb: Callbacks): HTMLElement {
  return section("pill", "Orb and voice pill", [presenceRow(draft, cb)]);
}
