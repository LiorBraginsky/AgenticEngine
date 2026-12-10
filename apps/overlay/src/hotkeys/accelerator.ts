/**
 * Global hotkeys as text: recorded from a key press in Settings, shown with Mac symbols.
 *
 * The grammar matches the engine's settings schema (packages/daemon/src/settings/schema.ts
 * HOTKEY_KEYS) and what the shell's global-hotkey crate parses (lib.rs): modifiers in the order
 * CommandOrControl, Control, Alt, Shift, then one key; at least one of ⌘ / ⌃ / ⌥, except keys that
 * type no text (F1–F20, PageUp, PageDown: schema HOTKEY_BARE_KEYS), which may stand alone for the voice hotkey only. Keep in step.
 * Keys are read by physical position (`code`), not `key`: Option+V types "√".
 */

export interface KeyPress {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type Recorded =
  | { kind: "ok"; accelerator: string }
  | { kind: "pending" }   // only modifiers so far
  | { kind: "cancel" }    // Escape alone
  | { kind: "invalid"; reason: string };

const NAMED: Readonly<Record<string, string>> = {
  Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Comma: "Comma", Period: "Period", Slash: "Slash", Semicolon: "Semicolon", Quote: "Quote",
  BracketLeft: "BracketLeft", BracketRight: "BracketRight", Backslash: "Backslash",
  Minus: "Minus", Equal: "Equal", Backquote: "Backquote",
};

/** Keys that may be a shortcut on their own (daemon schema HOTKEY_BARE_KEYS). */
const BARE_KEYS: ReadonlySet<string> = new Set([...Array.from({ length: 20 }, (_, i) => `F${i + 1}`), "PageUp", "PageDown"]);

const MODIFIER_CODES = /^(Meta|OS|Control|Alt|Shift)(Left|Right)?$/;

function keyName(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  const fn = /^F([1-9]|1[0-9]|20)$/.exec(code);
  if (fn) return code;
  return NAMED[code];
}

/** The mute shortcut (lib.rs MUTE_SHORTCUT, daemon RESERVED_HOTKEY): never another hotkey. */
export const RESERVED_ACCELERATOR = "Control+Alt+M";

/** `allowBare`: PageUp / PageDown / F-keys alone are fine (the voice hotkey; never the palette). */
export function acceleratorFromKey(e: KeyPress, allowBare = false): Recorded {
  if (MODIFIER_CODES.test(e.code)) return { kind: "pending" };
  const anyMod = e.metaKey || e.ctrlKey || e.altKey || e.shiftKey;
  if (e.code === "Escape" && !anyMod) return { kind: "cancel" };
  const name = keyName(e.code);
  const bare = allowBare && name !== undefined && BARE_KEYS.has(name);
  if (!(e.metaKey || e.ctrlKey || e.altKey) && !bare) return { kind: "invalid", reason: "Hold ⌘, ⌃ or ⌥ with the key." };
  if (name === undefined) return { kind: "invalid", reason: "That key can't be a shortcut." };
  const parts = [
    e.metaKey ? "CommandOrControl" : null,
    e.ctrlKey ? "Control" : null,
    e.altKey ? "Alt" : null,
    e.shiftKey ? "Shift" : null,
    name,
  ].filter((p): p is string => p !== null);
  const accelerator = parts.join("+");
  if (accelerator === RESERVED_ACCELERATOR) return { kind: "invalid", reason: "⌃⌥M is the mute shortcut." };
  return { kind: "ok", accelerator };
}

const SYMBOLS: Readonly<Record<string, string>> = {
  CommandOrControl: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧",
  PageUp: "PgUp", PageDown: "PgDn",
  Up: "↑", Down: "↓", Left: "←", Right: "→", Enter: "↩", Tab: "⇥", Backspace: "⌫", Delete: "⌦",
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]",
  Backslash: "\\", Minus: "-", Equal: "=", Backquote: "`",
};

/** "CommandOrControl+Shift+Space" → ["⌘", "⇧", "Space"] (one keycap each). */
export function acceleratorKeys(acc: string): string[] {
  return acc.split("+").map((p) => SYMBOLS[p] ?? p);
}

/** "CommandOrControl+Shift+Space" → "⌘⇧Space". */
export function formatAccelerator(acc: string): string {
  return acceleratorKeys(acc).join("");
}
