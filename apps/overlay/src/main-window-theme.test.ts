import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The main window (palette + voice pill) takes the Appearance theme, "system" by default, so it
// follows macOS light/dark. Two things would break that silently: a literal theme pin in main.ts
// and a native vibrancy that stays dark in light mode (hudWindow). main.ts is a side-effect
// module that needs the Tauri runtime, so this guards its source and the window config; the
// look itself is Lior's check on a Mac.
const main = readFileSync(join(import.meta.dir, "main.ts"), "utf8");

test("main window pins no literal theme", () => {
  expect(main).not.toMatch(/applyTheme\(\s*"(dark|light)"\s*\)/);
});

test("main window applies the Appearance theme at boot and on every appearance change", () => {
  // First frame: the local copy.
  expect(main).toMatch(/applyTheme\(getAppearance\(localStorage\)\.theme\)/);
  // applyAppearance (Engine copy at boot, settings saves, pill drags) re-applies it.
  const body = /const applyAppearance = \(a: AppearancePref\): void => \{([\s\S]*?)\n\};/.exec(main)?.[1] ?? "";
  expect(body).toContain("applyTheme(appearance.theme)");
});

test("main window vibrancy follows macOS appearance (popover, not the always-dark hudWindow)", () => {
  const conf = JSON.parse(readFileSync(join(import.meta.dir, "..", "src-tauri", "tauri.conf.json"), "utf8")) as {
    app: { windows: { label: string; windowEffects?: { effects: string[] } }[] };
  };
  const win = conf.app.windows.find((w) => w.label === "main");
  expect(win?.windowEffects?.effects).toEqual(["popover"]);
});
