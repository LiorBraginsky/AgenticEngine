import { keycaps } from "../ui/ds.js";

export function shortcutKeys(shortcut: string): string[] {
  const mods = /^[⌘⇧⌥⌃]*/.exec(shortcut)?.[0] ?? "";
  const rest = shortcut.slice(mods.length);
  return rest === "" ? [...mods] : [...mods, rest];
}

export function shortcutEl(shortcut: string, cls = "pl-item-key"): HTMLElement {
  const k = keycaps(shortcutKeys(shortcut), true);
  k.classList.add(cls);
  return k;
}
