import { afterAll, afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type EngineSettings, monthName, type ProactiveAction, type UsageDaysReply } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, type Engine, waitFor } from "../harness.js";
import { startFull } from "./full-settings.js";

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

const saved = (e: Engine): EngineSettings => JSON.parse(readFileSync(join(e.dataDir, "settings.json"), "utf8")) as EngineSettings;

async function cardOf(e: Engine, action: ProactiveAction): Promise<Page> {
  const ONE = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: ONE, available_monitors: [ONE], current_monitor: ONE, scale_factor: 1, get_all_windows: ["main", "widget", "settings", "memory"] })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  const offered = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
    method: "POST",
    headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
    body: JSON.stringify({ trigger: { kind: "limit", id: "task", label: "Tasks this month" }, text: "You reached your $2 limit for tasks this month.", action }),
  });
  expect(offered.status).toBe(202);
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const widget = await e.open("widget", "widget.html");
  await e.open("main", "index.html");
  await widget.locator(".proactive-card").waitFor();
  return widget;
}

async function choose(page: Page, list: string, option: string): Promise<void> {
  await page.getByRole("combobox", { name: list }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

const onLimit = (s: Page, id: string): Promise<true> => waitFor(`the link to land on ${id}`, async () => {
  const at = s.locator(`[data-setting="${id}"]`);
  const box = await at.boundingBox();
  const size = s.viewportSize()!;
  return (box !== null && box.y >= 0 && box.y + box.height <= size.height && (await at.evaluate((n) => n.contains(n.ownerDocument.activeElement)))) || undefined;
});

test("the card about a reached limit leads to the month's limit on Spending, the other limits are one press away, and both are saved", async () => {
  const e = (engine = await startFull({ proactivity: { speakFirst: "once" } }));
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  const widget = await cardOf(e, { kind: "open_limits" });
  await e.shot(widget, "limit-card");
  await widget.locator(".proactive-card").getByRole("button", { name: "Open Limits" }).click();
  await waitFor("Settings asked for", () => e.callsOf("open_window").some((c) => c.args["label"] === "settings" && c.args["section"] === "limits") || undefined);

  await s.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "settings" }, event: "settings://focus", payload: { section: "limits" } })`);
  await onLimit(s, "limit-total");
  await s.locator("#month-root").getByText(/^About \$2\.68 in /).waitFor();
  await choose(s, "Limit for the month", "$20");
  await s.getByText("About $2.68 of $20").waitFor();
  await s.locator('[data-setting="limits"]').getByRole("button").click();
  await s.getByRole("heading", { level: 1, name: "Limits for each kind of work" }).waitFor();
  await choose(s, "Limit for tasks", "$10");
  await waitFor("the choices on disk", () => {
    const { limits } = saved(e);
    return (limits?.usd.total === 20 && limits.usd.task === 10) || undefined;
  });
  await e.shot(s, "limits");
  await s.setViewportSize({ width: 640, height: 480 });
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
  expect((await s.getByText("About $1.84 of $10").boundingBox())!.height).toBeLessThan(24);
  await e.shot(s, "limits-small");
  await s.locator("#settings-back").click();
  await s.getByRole("heading", { level: 1, name: "Spending" }).waitFor();
  await s.getByText("Tasks $10", { exact: true }).waitFor();
  await waitFor("the row it came from focused", async () => (await s.locator('[data-setting="limits"] button').evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

test("the window opened from the card for the first time starts on the limit that is reached", async () => {
  const e = (engine = await startFull({ limits: { usd: { total: 20, task: 1 } } }));
  const s = await e.open("settings", "settings.html#limits");
  await onLimit(s, "limit-task");
  await s.getByText("Tasks wait.").waitFor();
  expect(await s.locator('.ds-side-item[aria-current="page"]').innerText()).toBe("Spending");
  await s.locator("#settings-back").click();
  await s.getByText("Tasks wait · Tasks $1, reached").waitFor();
  expect(await s.locator("#settings-main").getAttribute("data-tab")).toBe("spending");
}, T);

test("the link goes by what is spent now, not by what Spending read when it was last open", async () => {
  const e = (engine = await startFull({ limits: { usd: { task: 1 } } }));
  const day = `${monthName(new Date())}-01`;
  let usd = 0.5;
  let answered = Promise.resolve();
  await e.context.route((u) => u.pathname === "/settings/usage", async (route) => {
    const json: UsageDaysReply = {
      since: 1,
      rows: [{ day, provider: "p", model: "m", endpoint: null, activity: "task", billing: "metered", calls: 1, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls: 0 } }],
    };
    await answered;
    await route.fulfill({ json });
  });
  const s = await e.open("settings", "settings.html");
  const link = 'window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "settings" }, event: "settings://focus", payload: { section: "limits" } })';
  await s.locator('#settings-sidebar .ds-side-item[data-id="spending"]').click();
  await s.getByText("About $0.50 in ").waitFor();
  await s.locator('#settings-sidebar .ds-side-item[data-id="general"]').click();

  usd = 1.5;
  const { promise, resolve } = Promise.withResolvers<void>();
  answered = promise;
  const settingsRead = s.waitForResponse((r) => new URL(r.url()).pathname === "/settings");
  await s.evaluate(`${link}; window.dispatchEvent(new Event("focus"));`);
  await (await settingsRead).finished();
  await s.locator('#settings-main[data-tab="spending"]').waitFor();
  await s.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
  resolve();
  await onLimit(s, "limit-task");
  await s.getByText("About $1.50 of $1").waitFor();

  usd = 0.5;
  await s.evaluate(link);
  await onLimit(s, "limit-total");
  await s.getByText("About $0.50 in ").waitFor();
}, T);

test("Go on this month on the card is saved, and the page of the limits stops saying that tasks wait", async () => {
  const e = (engine = await startFull({ proactivity: { speakFirst: "once" }, limits: { usd: { task: 1 } } }));
  const month = monthName(new Date());
  const s = await e.open("settings", "settings.html");
  await s.locator('#settings-sidebar .ds-side-item[data-id="spending"]').click();
  await s.locator('[data-setting="limits"]').getByRole("button").click();
  await s.getByText("Tasks wait.").waitFor();
  const widget = await cardOf(e, { kind: "open_limits", ask: { month, usd: { task: 1 } } });
  await e.shot(widget, "limit-card-asks");
  await widget.locator(".proactive-card").getByRole("button", { name: "Go on this month" }).click();
  await waitFor("the yes on disk", () => saved(e).limits?.goOn?.usd.task === 1 || undefined);
  expect(saved(e).limits).toMatchObject({ usd: { task: 1 }, goOn: { month, usd: { task: 1 } } });
  await s.evaluate('window.dispatchEvent(new Event("focus"))');
  await s.getByText("Tasks wait.").waitFor({ state: "hidden" });
  expect(await s.getByText("About $1.84 of $1").isVisible()).toBe(true);
}, T);
