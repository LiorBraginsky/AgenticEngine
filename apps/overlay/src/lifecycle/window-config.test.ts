/**
 * Pins window settings in tauri.conf.json that only show their effect on a Mac.
 *
 * acceptFirstMouse: the pill is shown without activating the app (the user keeps typing in their
 * own app), so the app is inactive when the pill is pressed. Without it macOS spends the first
 * press on activating the app and the webview never sees it: a drag would not start and × would
 * need two clicks (wry: WryWebView acceptsFirstMouse).
 *
 * The widget window (cards) does NOT take it: an approval card that appears under the pointer
 * while the user is clicking in their own app must not be answered by that click. Changing that
 * touches the approval gate, which is Lior's call.
 */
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
