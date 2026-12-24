import { afterAll, afterEach, expect, test } from "bun:test";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine } from "../harness.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toStrictEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

const SHOWN = `(() => {
  const main = document.getElementById("settings-main");
  const parts = [...main.querySelectorAll("[data-tab]")];
  for (const p of parts) p.hidden = false;
  const shown = parts.filter((p) => getComputedStyle(p).display !== "none");
  return { tab: main.dataset.tab, own: shown.filter((p) => p.dataset.tab === main.dataset.tab).length, foreign: shown.filter((p) => p.dataset.tab !== main.dataset.tab).map((p) => p.id || p.dataset.section || p.className) };
})()`;

test("every Settings tab shows its own sections and none of another tab", async () => {
  const e = (engine = await Engine.start());
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  const buttons = s.locator("#settings-sidebar [data-id]");
  const seen = new Set<string>();
  for (let i = 0; i < (await buttons.count()); i++) {
    await buttons.nth(i).click();
    const { tab, own, foreign } = (await s.evaluate(SHOWN)) as { tab: string; own: number; foreign: string[] };
    seen.add(tab);
    expect({ tab, foreign }).toEqual({ tab, foreign: [] });
    expect({ tab, empty: own === 0 }).toEqual({ tab, empty: false });
  }
  const used = (await s.evaluate(`[...document.querySelectorAll("#settings-main [data-tab]")].map((p) => p.dataset.tab)`)) as string[];
  expect(used.filter((t) => !seen.has(t))).toEqual([]);
  expect(seen.size).toBeGreaterThan(5);
}, T);
