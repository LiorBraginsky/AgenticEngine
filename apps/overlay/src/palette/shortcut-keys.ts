export function shortcutKeys(shortcut: string): string[] {
  const mods = /^[⌘⇧⌥⌃]*/.exec(shortcut)?.[0] ?? "";
  const rest = shortcut.slice(mods.length);
  return rest === "" ? [...mods] : [...mods, rest];
}
