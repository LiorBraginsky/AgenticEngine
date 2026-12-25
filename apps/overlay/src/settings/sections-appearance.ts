import { choice, row, section, select } from "./dom.js";
import { DEFAULT_APPEARANCE, PILL_POSITIONS, PILL_STYLES, THEMES, parseAppearance, type PillPosition, type PillStyle, type Theme } from "../appearance/prefs.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const THEME_LABELS: Record<Theme, string> = { system: "Same as macOS", light: "Light", dark: "Dark" };
const POSITION_LABELS: Record<PillPosition, string> = {
  "top-right": "Top right",
  "top-center": "Top centre",
  "top-left": "Top left",
  "bottom-right": "Bottom right",
  "bottom-center": "Bottom centre",
  "bottom-left": "Bottom left",
  custom: "Where I dragged it",
};
const STYLE_LABELS: Record<PillStyle, string> = { captions: "Two lines", compact: "One line" };

export const PILL_DRAG_HINT = "Drag the pill to put it anywhere; it stays there.";

function edit(cb: Callbacks, mutate: (a: NonNullable<EngineSettings["appearance"]>) => void): void {
  cb.edit((d) => {
    const a = parseAppearance(d.appearance ?? DEFAULT_APPEARANCE);
    mutate(a);
    d.appearance = a;
  });
}

export function lookSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const a = parseAppearance(draft.appearance);
  const themes = view.catalog.themes ?? [...THEMES];
  const theme = choice("theme", "Theme", themes.map((t) => ({ value: t, label: THEME_LABELS[t] })), a.theme, (v) =>
    edit(cb, (x) => { x.theme = v; }),
  );
  return section("look", "Look", [row("theme", theme, "For Settings, the palette and the voice pill.")]);
}

export function pillSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const a = parseAppearance(draft.appearance);
  const positions = (view.catalog.pillPositions ?? [...PILL_POSITIONS]).filter((p) => p !== "custom" || a.pill.custom !== null);
  const position = select("pill-position", positions.map((p) => ({ value: p, label: POSITION_LABELS[p] })), a.pill.position, (v) =>
    edit(cb, (x) => { x.pill.position = v as PillPosition; }),
  );
  const styles = view.catalog.pillStyles ?? [...PILL_STYLES];
  const style = choice("pill-style", "Text", styles.map((s) => ({ value: s, label: STYLE_LABELS[s] })), a.pill.style, (v) =>
    edit(cb, (x) => { x.pill.style = v; }),
  );
  return section("pill", "Voice pill", [
    row("pill-position", position, PILL_DRAG_HINT, "Position"),
    row("pill-text", style, "Shows what you say, what Engine does, and its answer.", "Text"),
  ]);
}
