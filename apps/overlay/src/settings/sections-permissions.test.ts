import { afterEach, expect, test } from "bun:test";
import { createSettingsController } from "./controller.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import type { PageId } from "./page-list.js";
import type { EngineSettings } from "./types.js";

let root: HTMLElement | undefined;
afterEach(() => root?.remove());

async function openPage(change: (s: EngineSettings) => void = () => undefined) {
  const view = sampleView();
  change(view.settings);
  const engine = revisioned(view);
  root = document.createElement("div");
  document.body.appendChild(root);
  const opened: PageId[] = [];
  const c = createSettingsController({ api: { fetchFn: engine.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root, open: (id) => opened.push(id) });
  await c.load();
  const page = root.querySelector<HTMLElement>('.st-page[data-tab="permissions"]')!;
  const prepare = (): [string, boolean][] => [...page.querySelectorAll<HTMLInputElement>("input[name=prepare]")].map((i) => [i.value, i.checked]);
  return { c, engine, page, opened, prepare };
}

test("What connected apps may do leads to Connectors", async () => {
  const s = await openPage();
  const row = s.page.querySelector<HTMLElement>('[data-setting="connected-apps"]')!;
  expect([...row.querySelectorAll(".ds-press-title, .ds-press-sub")].map((n) => n.textContent)).toEqual(["What connected apps may do", "Each app has its own page."]);
  row.querySelector("button")!.click();
  expect(s.opened).toEqual(["connectors"]);
});

test("preparing has no 'Ask each time', because nothing asks: a saved one shows as Never, and a choice is saved", async () => {
  const s = await openPage((d) => { d.proactivity.prepare = "once"; });
  expect(s.prepare()).toEqual([["never", true], ["armed", false]]);
  s.page.querySelector<HTMLInputElement>("input[name=prepare][value=armed]")!.click();
  await s.c.flush();
  expect([s.engine.get().proactivity.prepare, s.prepare()]).toEqual(["armed", [["never", false], ["armed", true]]]);
});
