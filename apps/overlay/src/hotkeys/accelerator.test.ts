import { describe, expect, test } from "bun:test";
import { acceleratorFromKey, formatAccelerator } from "./accelerator.js";

const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("recording a hotkey from a key press", () => {
  test("modifiers in the canonical order the shell and the engine expect", () => {
    expect(acceleratorFromKey(key("Space", { metaKey: true, shiftKey: true }))).toEqual({ kind: "ok", accelerator: "CommandOrControl+Shift+Space" });
    expect(acceleratorFromKey(key("Space", { altKey: true, shiftKey: true }))).toEqual({ kind: "ok", accelerator: "Alt+Shift+Space" });
    expect(acceleratorFromKey(key("KeyK", { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }))).toEqual({
      kind: "ok",
      accelerator: "CommandOrControl+Control+Alt+Shift+K",
    });
  });

  test("letters, digits, F-keys, arrows and punctuation by physical key (Option+V types √)", () => {
    expect(acceleratorFromKey(key("KeyV", { altKey: true }))).toEqual({ kind: "ok", accelerator: "Alt+V" });
    expect(acceleratorFromKey(key("Digit1", { metaKey: true }))).toEqual({ kind: "ok", accelerator: "CommandOrControl+1" });
    expect(acceleratorFromKey(key("F5", { ctrlKey: true }))).toEqual({ kind: "ok", accelerator: "Control+F5" });
    expect(acceleratorFromKey(key("ArrowUp", { altKey: true }))).toEqual({ kind: "ok", accelerator: "Alt+Up" });
    expect(acceleratorFromKey(key("Period", { metaKey: true, shiftKey: true }))).toEqual({ kind: "ok", accelerator: "CommandOrControl+Shift+Period" });
  });

  test("a modifier on its own is still being held: keep waiting", () => {
    expect(acceleratorFromKey(key("ShiftLeft", { shiftKey: true }))).toEqual({ kind: "pending" });
    expect(acceleratorFromKey(key("MetaRight", { metaKey: true }))).toEqual({ kind: "pending" });
  });

  test("no real modifier, or a key the shell cannot bind, is refused with a reason", () => {
    expect(acceleratorFromKey(key("KeyA"))).toEqual({ kind: "invalid", reason: "Hold ⌘, ⌃ or ⌥ with the key." });
    expect(acceleratorFromKey(key("KeyA", { shiftKey: true }))).toEqual({ kind: "invalid", reason: "Hold ⌘, ⌃ or ⌥ with the key." });
    expect(acceleratorFromKey(key("IntlBackslash", { altKey: true }))).toEqual({ kind: "invalid", reason: "That key can't be a shortcut." });
  });

  test("PageUp, PageDown and F-keys may stand alone where allowed (voice; they type no text)", () => {
    expect(acceleratorFromKey(key("PageUp"), true)).toEqual({ kind: "ok", accelerator: "PageUp" });
    expect(acceleratorFromKey(key("PageDown", { shiftKey: true }), true)).toEqual({ kind: "ok", accelerator: "Shift+PageDown" });
    expect(acceleratorFromKey(key("F13"), true)).toEqual({ kind: "ok", accelerator: "F13" });
    expect(acceleratorFromKey(key("Home"), true)).toEqual({ kind: "invalid", reason: "Hold ⌘, ⌃ or ⌥ with the key." });
    // Not for the palette hotkey.
    expect(acceleratorFromKey(key("PageUp"))).toEqual({ kind: "invalid", reason: "Hold ⌘, ⌃ or ⌥ with the key." });
    expect(formatAccelerator("PageUp")).toBe("PgUp");
  });

  test("Escape alone cancels recording", () => {
    expect(acceleratorFromKey(key("Escape"))).toEqual({ kind: "cancel" });
  });
});

describe("showing a hotkey", () => {
  test("Mac symbols", () => {
    expect(formatAccelerator("CommandOrControl+Shift+Space")).toBe("⌘⇧Space");
    expect(formatAccelerator("Alt+Shift+Space")).toBe("⌥⇧Space");
    expect(formatAccelerator("Control+Alt+M")).toBe("⌃⌥M");
    // Review: the mute shortcut is never recorded as another hotkey (the Engine would refuse it).
    expect(acceleratorFromKey({ code: "KeyM", metaKey: false, ctrlKey: true, altKey: true, shiftKey: false })).toEqual({ kind: "invalid", reason: "⌃⌥M is the mute shortcut." });
    expect(formatAccelerator("Alt+Up")).toBe("⌥↑");
    expect(formatAccelerator("CommandOrControl+Period")).toBe("⌘.");
  });
});
