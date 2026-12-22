import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface WindowConf { label: string; acceptFirstMouse?: boolean }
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
