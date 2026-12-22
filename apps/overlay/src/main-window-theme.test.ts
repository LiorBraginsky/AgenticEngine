import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const main = readFileSync(join(import.meta.dir, "main.ts"), "utf8");

test("main window pins no literal theme", () => {
  expect(main).not.toMatch(/applyTheme\(\s*"(dark|light)"\s*\)/);
});

test("main window applies the Appearance theme at boot and on every appearance change", () => {
  expect(main).toMatch(/applyTheme\(getAppearance\(localStorage\)\.theme\)/);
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
