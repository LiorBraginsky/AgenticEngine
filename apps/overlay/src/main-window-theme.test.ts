import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The main window (palette + voice pill) follows macOS appearance: both are on --ds-* tokens
// (WP4, WP5), so nothing pins the theme and the native vibrancy must be a material that turns
// light in light mode (hudWindow stays dark and would muddy the light glass).
test("main window follows macOS light/dark: no pinned theme, appearance-following vibrancy", () => {
  const main = readFileSync(join(import.meta.dir, "main.ts"), "utf8");
  expect(main).not.toMatch(/applyTheme\(\s*"(dark|light)"\s*\)/);

  const conf = JSON.parse(readFileSync(join(import.meta.dir, "..", "src-tauri", "tauri.conf.json"), "utf8")) as {
    app: { windows: { label: string; windowEffects?: { effects: string[] } }[] };
  };
  const win = conf.app.windows.find((w) => w.label === "main");
  expect(win?.windowEffects?.effects).toEqual(["popover"]);
});
