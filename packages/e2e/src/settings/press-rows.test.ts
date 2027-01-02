import { afterAll, afterEach, expect, test } from "bun:test";
import type { Locator, Page } from "playwright-core";
import type { SettingsView } from "@agentic/contracts";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function openPage(e: Engine, name: string, [width, height]: readonly [number, number] = [960, 640]): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width, height });
  await s.getByText("Engine connected").waitFor();
  await s.locator(`#settings-sidebar .ds-side-item[data-id="${name}"]`).click();
  return s;
}

const pressAtLeft = async (s: Page, row: Locator): Promise<void> => {
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  await s.mouse.click(box.x + 20, box.y + box.height / 2);
};

test("in General Show in Finder and Open answer a press anywhere in their row", async () => {
  const e = (engine = await startFull());
  let opened = 0;
  await e.context.route((u) => u.pathname === "/settings/open", async (route) => {
    opened += 1;
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { ok: true } });
  });
  const s = await openPage(e, "general");
  await pressAtLeft(s, s.locator('[data-setting="logs"]'));
  await waitFor("the logs to open", () => opened === 1 || undefined);
  await pressAtLeft(s, s.locator('[data-setting="activity-log"]'));
  await s.getByRole("heading", { level: 1, name: "Activity log" }).waitFor();
}, T);

test("a hotkey in General answers the pointer", async () => {
  const s = await openPage((engine = await startFull()), "general");
  const keys = s.locator(".hotkey");
  expect(await keys.count()).toBe(2);
  for (const row of await keys.all()) {
    const ring = (): Promise<string> => row.locator(".ds-key").first().evaluate((n) => n.ownerDocument.defaultView!.getComputedStyle(n).boxShadow);
    await s.mouse.move(1, 1);
    const rest = await ring();
    await row.hover();
    await waitFor("the key to light up", async () => (await ring()) !== rest || undefined);
  }
}, T);

const LIT = [["general", undefined, '[data-setting="activity-log"]'], ["models", undefined, '[data-job="listens"]'], ["models", "thinks", ".mm-row"], ["memory", undefined, ".mem-section"]] as const;

test.each([[640, 480], [960, 640]] as const)("at %i x %i a lit row is rounded, has space beside its words and pushes nothing sideways", async (width, height) => {
  const e = (engine = await startFull());
  const s = await openPage(e, "general", [width, height]);
  for (const [tab, inner, selector] of LIT) {
    await s.locator(`#settings-sidebar .ds-side-item[data-id="${tab}"]`).click();
    if (inner !== undefined) await openInner(s, inner);
    const row = s.locator(`${selector}:visible`).first();
    await row.hover();
    const seen = await row.evaluate((n) => {
      const view = n.ownerDocument.defaultView!;
      const lit = [n, ...n.querySelectorAll("*")].find((x) => view.getComputedStyle(x).backgroundImage.includes("gradient"));
      if (lit === undefined) return "not lit";
      const main = n.ownerDocument.querySelector("#settings-main")!;
      const box = lit.getBoundingClientRect();
      const words = [...lit.querySelectorAll("*")].filter((x) => x.childElementCount === 0 && x.textContent.trim() !== "" && x.getBoundingClientRect().width > 1).map((x) => x.getBoundingClientRect());
      return {
        isRound: Number.parseFloat(view.getComputedStyle(lit).borderTopLeftRadius) > 0,
        hasLeft: Math.min(...words.map((w) => w.left)) - box.left >= 8,
        hasRight: box.right - Math.max(...words.map((w) => w.right)) >= 8,
        isInside: box.left >= main.getBoundingClientRect().left && main.scrollWidth <= main.clientWidth,
      };
    });
    expect({ tab, inner, seen }).toEqual({ tab, inner, seen: { isRound: true, hasLeft: true, hasRight: true, isInside: true } });
  }
}, T);

test.each([["memory", '#settings-main input[type="checkbox"]'], ["voice", '#settings-main input[name="voice-mode"]:not(:checked)']] as const)("in the smallest window a double press on Undo in %s presses nothing that lies under the notice", async (tab, control) => {
  const e = (engine = await startFull());
  const s = await openPage(e, tab, [640, 480]);
  const saved = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings;
  const controls = (): Promise<boolean[]> => s.locator("#settings-main input:visible").evaluateAll((all) => all.map((n) => n.matches(":checked")));
  const before = [(await saved()).voice, await controls()];
  await s.locator(`${control}:visible`).last().evaluate((n) => { (n as unknown as { click(): void }).click(); });
  const undo = s.locator('[name="toast-undo"]');
  await undo.waitFor();
  const box = (await undo.boundingBox())!;
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await s.mouse.click(...at);
  await s.locator("[data-toast]").getByText("Undone").waitFor();
  const isOnNotice = await s.locator("[data-toast]").evaluate((n, [x, y]) => n.contains(n.ownerDocument.elementFromPoint(x, y)), at);
  await s.mouse.click(...at, { clickCount: 2 });
  await s.waitForLoadState("networkidle");
  expect([isOnNotice, (await saved()).voice, await controls()]).toEqual([true, ...before]);
}, T);
