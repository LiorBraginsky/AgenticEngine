import { keycaps } from "../ds.js";
import { el } from "../dom/dom.js";

export interface ShortcutTileOptions {
  picture: Node;
  name: string;
  blurb: string;
  attrs?: Readonly<Record<string, string>>;
}

export interface ShortcutTile {
  readonly el: HTMLElement;
  readonly key: HTMLButtonElement;
  show(keys: readonly string[], label: string): void;
  say(problem: string): void;
}

export function shortcutTile({ picture, name, blurb, attrs = {} }: ShortcutTileOptions): ShortcutTile {
  const key = el("button", "ds-shortcut-key");
  key.type = "button";
  for (const [attr, value] of Object.entries(attrs)) key.setAttribute(attr, value);
  const problem = el("p", "ds-shortcut-problem");
  problem.setAttribute("role", "status");
  const picked = el("div", "ds-shortcut-picture", [picture]);
  picked.setAttribute("aria-hidden", "true");
  const box = el("div", "ds-shortcut-box", [picked, el("span", "ds-shortcut-name", [name]), el("span", "ds-shortcut-blurb", [blurb]), key]);
  return {
    el: el("div", "ds-shortcut", [box, problem]),
    key,
    show(keys, label) {
      if (key.textContent !== keys.join("")) key.replaceChildren(keycaps(keys));
      key.setAttribute("aria-label", label);
    },
    say(text) {
      if (problem.textContent !== text) problem.textContent = text;
    },
  };
}
