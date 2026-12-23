import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ORB_WINDOW } from "../palette/corner-orb.js";

interface WindowConf { label: string; width?: number; height?: number; acceptFirstMouse?: boolean; focusable?: boolean }
const conf = JSON.parse(readFileSync(join(import.meta.dir, "../../src-tauri/tauri.conf.json"), "utf8")) as { app: { windows: WindowConf[] } };
const byLabel = (label: string): WindowConf | undefined => conf.app.windows.find((w) => w.label === label);

test("the main window (palette, voice pill) takes the first press while the app is inactive", () => {
  expect(byLabel("main")?.acceptFirstMouse).toBe(true);
});

test("cards, Settings and Memory keep the macOS default: the first click only brings them forward", () => {
  for (const label of ["widget", "settings", "memory"]) {
    expect(byLabel(label)).toBeDefined();
    expect(byLabel(label)?.acceptFirstMouse).toBeUndefined();
  }
});

test("the corner orb can never take the keyboard: showing it would blur the palette, and the palette hides on blur", () => {
  expect(byLabel("orb")).toBeDefined();
  expect(byLabel("orb")?.focusable).toBe(false);
});

test("the orb's window is as large as the code that places it by its centre believes", () => {
  expect({ width: byLabel("orb")?.width, height: byLabel("orb")?.height }).toEqual({ width: ORB_WINDOW, height: ORB_WINDOW });
});

test("the palette and the widget can take the keyboard: both have fields to type in", () => {
  for (const label of ["main", "widget"]) {
    expect(byLabel(label)).toBeDefined();
    expect(byLabel(label)?.focusable).not.toBe(false);
  }
});

test("the bundle tells macOS why it uses the microphone: without that text the first use ends the app", () => {
  const plist = readFileSync(join(import.meta.dir, "../../src-tauri/Info.plist"), "utf8");
  expect(plist).not.toContain("<!--");
  const reason = /<key>NSMicrophoneUsageDescription<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1] ?? "";
  expect(reason.trim()).not.toBe("");
});

test("no window may register or drop a global hotkey: only the shell does", () => {
  const dir = join(import.meta.dir, "../../src-tauri/capabilities");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  expect(files).toContain("default.json");
  const granted = files.flatMap((f) => {
    const { permissions } = JSON.parse(readFileSync(join(dir, f), "utf8")) as { permissions: (string | { identifier: string })[] };
    return permissions.map((p) => (typeof p === "string" ? p : p.identifier));
  });
  expect(granted).toContain("core:default");
  expect(granted.filter((p) => p.startsWith("global-shortcut:"))).toEqual([]);
});
