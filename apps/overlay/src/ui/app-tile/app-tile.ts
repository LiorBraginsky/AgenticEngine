import { el } from "../dom/dom.js";
import { icon } from "../icon/icon.js";

export interface AppTileOptions {
  mark: Node;
  title: string;
  sub: string;
  onClick: () => void;
  end?: HTMLButtonElement | null;
  attrs?: Readonly<Record<string, string>>;
}

export function appTile({ mark, title, sub, onClick, end = null, attrs = {} }: AppTileOptions): HTMLElement {
  const open = el("button", "ds-app-open", [
    mark,
    el("span", "ds-app-text", [el("span", "ds-app-title", [title]), sub === "" ? null : el("span", "ds-app-sub", [sub])]),
  ]);
  open.type = "button";
  for (const [name, value] of Object.entries(attrs)) open.setAttribute(name, value);
  open.addEventListener("click", onClick);
  return el("div", "ds-app-tile", [open, end ?? icon("next", 16)]);
}

export function appGrid(tiles: readonly HTMLElement[] = []): HTMLElement {
  return el("div", "ds-app-grid", [...tiles]);
}
