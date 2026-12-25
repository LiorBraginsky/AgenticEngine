import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { WINDOW_KINDS, type ColorPref, type WindowKind } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { applyTheme } from "../ui/ds.js";
import { fillFor, panelKind, tones } from "./color.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, type AppearancePref } from "./prefs.js";

const STYLE_ID = "window-look";

function rules(color: ColorPref, root: string, dark: boolean): string {
  return WINDOW_KINDS.map((kind) => {
    const tokens = Object.entries(tones(fillFor(color, kind), { ...color.panel, kind: panelKind(color, kind) }, dark));
    const window = `[data-window="${kind}"]`;
    return `${root}${window}, ${root} ${window} { ${tokens.map(([name, value]) => `${name}: ${value};`).join(" ")} }\n`;
  }).join("");
}

export function lookCss(color: ColorPref): string {
  const light = rules(color, ':root:not([data-theme="dark"])', false);
  const dark = (root: string): string => rules(color, root, true);
  return `${light}@media (prefers-color-scheme: dark) {\n${dark(':root:not([data-theme="light"])')}}\n${dark(':root[data-theme="dark"]')}`;
}

function mark(name: "tinted" | "panels", kinds: readonly WindowKind[]): void {
  const { dataset } = document.documentElement;
  if (kinds.length === 0) delete dataset[name];
  else dataset[name] = kinds.join(" ");
}

export function paintWindows(color: ColorPref): void {
  const { dataset } = document.documentElement;
  if (dataset["tinted"] === undefined && dataset["window"] === "windows") background(invoke("set_page_under_title_bar", { under: true }), "appearance");
  mark("tinted", WINDOW_KINDS);
  mark("panels", WINDOW_KINDS.filter((kind) => panelKind(color, kind) !== "off"));
  let style = document.getElementById(STYLE_ID);
  if (style === null) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = lookCss(color);
}

export function showAppearance(appearance: AppearancePref): void {
  applyTheme(appearance.theme);
  paintWindows(appearance.color);
}

export function followAppearance(show: (appearance: AppearancePref) => void = showAppearance): void {
  const stored = (): void => show(getAppearance(localStorage));
  stored();
  window.addEventListener("storage", stored);
  background(listen<unknown>(EV_APPEARANCE_PREF, (event) => show(parseAppearance(event.payload))), "appearance");
}
