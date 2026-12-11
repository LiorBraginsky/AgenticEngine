/**
 * Pins window settings in tauri.conf.json that only show their effect on a Mac.
 *
 * acceptFirstMouse: the pill and the cards are shown without activating the app (the user keeps
 * typing in their own app), so the app is inactive when they are clicked. Without it macOS spends
 * the first press on activating the app and the webview never sees it: a drag would not start and
 * × or Allow would need two clicks (wry: WryWebView acceptsFirstMouse).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface WindowConf { label: string; acceptFirstMouse?: boolean }
const conf = JSON.parse(readFileSync(join(import.meta.dir, "../../src-tauri/tauri.conf.json"), "utf8")) as { app: { windows: WindowConf[] } };
const byLabel = (label: string): WindowConf | undefined => conf.app.windows.find((w) => w.label === label);

test("the overlay windows take the first press while the app is inactive (pill drag, card buttons)", () => {
  expect(byLabel("main")?.acceptFirstMouse).toBe(true);
  expect(byLabel("widget")?.acceptFirstMouse).toBe(true);
});

test("ordinary windows keep the macOS default: the first click only brings them forward", () => {
  expect(byLabel("settings")?.acceptFirstMouse).toBeUndefined();
  expect(byLabel("memory")?.acceptFirstMouse).toBeUndefined();
});
