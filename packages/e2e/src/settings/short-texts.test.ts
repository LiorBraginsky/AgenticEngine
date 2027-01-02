import { afterAll, afterEach, expect, test } from "bun:test";
import type { EngineSettings } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, type Engine, settled } from "../harness.js";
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

async function openPage(name: string, settings: Partial<EngineSettings> = {}): Promise<Page> {
  const e = (engine = await startFull(settings));
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 960, height: 720 });
  await s.getByText("Engine connected").waitFor();
  await goTo(s, name);
  return s;
}
const goTo = (s: Page, name: string): Promise<void> => s.locator("#settings-sidebar").getByRole("button", { name, exact: true }).click();

async function explained(s: Page, about: string): Promise<string> {
  const sign = s.getByRole("button", { name: `About ${about}`, exact: true });
  await sign.click();
  const panel = s.locator(`[id="${await sign.getAttribute("aria-describedby")}"]`);
  await panel.waitFor({ state: "visible" });
  const said = (await panel.innerText()).replace(/\s+/g, " ");
  await s.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  return said;
}

const UNDER_A_NAME = ".field-text > .hint, .ds-press-sub, .mem-section-sub, .lm-when, .lm-name small, .us-foot, .lm-foot .ds-tip-line > :first-child";
const wrapped = (s: Page, within: string): Promise<{ seen: number; wrapped: string[] }> => s.evaluate(`(() => {
  const all = [...document.querySelectorAll(${JSON.stringify(within)})].flatMap((n) => [...n.querySelectorAll(${JSON.stringify(UNDER_A_NAME)})]).filter((n) => n.getClientRects().length > 0 && n.textContent !== "");
  const lines = (n) => { const range = document.createRange(); range.selectNodeContents(n); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; };
  return { seen: all.length, wrapped: all.filter((n) => lines(n) > 1).map((n) => n.textContent) };
})()`);

const PAGES: readonly [string, string, string, number, Readonly<Record<string, readonly string[]>>][] = [
  ["Memory", "", "#settings-main", 7, {
    "Remember facts about me": ["Engine notices things like your name or your plans and uses them later."],
    "Summarise my days": [
      "A long conversation keeps its thread, and you can ask “What did I do last Tuesday?”",
      "Your AI gets your conversations to write the summaries and a short page of what matters now, and reads that page with every message.",
      "Both are saved on this Mac. If you turn this off, the page is erased.",
    ],
  }],
  ["Connectors", "", '[data-section="screen"]', 1, {
    "See the screen": [
      "When you ask about the screen, and while you go on talking about it.",
      "The window in front, as text, never as a picture. Password apps are never read.",
      "A separate switch. While it works, it reads the windows it works in.",
    ],
  }],
  ["Voice and language", "When Engine speaks first", "#settings-main", 4, {
    "Speak first": ["Engine shows a silent card.", "While you talk with Engine, it also tells you how your tasks ended."],
    "This place is private": ["Engine speaks first only where you marked the place private."],
  }],
  ["Spending", "", "#settings-main", 3, {
    "this month": ["Models on this Mac are free."],
    "these amounts": ["They come from public prices, so your bill may differ.", "It has no known price and is not in the sum."],
  }],
  ["Spending", "Limits for each kind of work", "#settings-main", 5, {
    "When a limit is reached": ["Tasks and memory can pause. Talking never stops by itself."],
    "what is counted": ["Models on this Mac and subscriptions.", "Estimates from public prices."],
  }],
];

test("at 960 wide every line under a name is one line, and each longer fact is one press on its sign away", async () => {
  const s = await openPage("General");
  for (const [tab, inner, within, least, facts] of PAGES) {
    await goTo(s, tab);
    if (inner !== "") await s.locator("#settings-main").getByRole("button", { name: inner }).click();
    if (tab === "Spending") await s.locator(inner === "" ? ".us-foot" : ".lm-spent:not(:empty)").first().waitFor();
    if (tab.startsWith("Voice")) await s.getByText("Right now Engine stays quiet").waitFor();
    const lines = await wrapped(s, within);
    expect({ tab, inner, wrapped: lines.wrapped }).toEqual({ tab, inner, wrapped: [] });
    expect(lines.seen).toBeGreaterThanOrEqual(least);
    for (const [about, told] of Object.entries(facts)) {
      const said = await explained(s, about);
      for (const fact of told) expect(said).toContain(fact);
    }
  }
}, T);

test("the line under Summarise my days says who reads the days while it is off, and what turning off erases while it is on", async () => {
  const s = await openPage("Memory", { memory: { facts: "on", summaries: "off", since: null } });
  const row = s.locator('[data-setting="memory-summaries"]');
  await row.getByText("Your AI reads your conversations", { exact: true }).waitFor();
  await row.getByRole("switch", { name: "Summarise my days", exact: true }).click();
  await row.getByText("Turning off erases the current page", { exact: true }).waitFor();
  await s.locator("[data-toast]").getByText("Saved", { exact: true }).waitFor();
  await settled(s);
  expect(await explained(s, "Summarise my days")).toContain("Your AI gets your conversations");
}, T);

test("an explanation opened while a change is being saved stays open when the page is drawn anew", async () => {
  const s = await openPage("Memory", { memory: { facts: "on", summaries: "off", since: null } });
  const saving = Promise.withResolvers<void>();
  await engine!.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() === "PUT") await saving.promise;
    await route.fallback();
  });
  const row = s.locator('[data-setting="memory-summaries"]');
  await row.getByRole("switch", { name: "Summarise my days", exact: true }).click();
  await row.getByRole("button", { name: "About Summarise my days", exact: true }).click();
  const panel = row.getByRole("tooltip");
  await panel.waitFor({ state: "visible" });
  saving.resolve();
  await row.getByText("Turning off erases the current page", { exact: true }).waitFor();
  await s.locator("[data-toast]").getByText("Saved", { exact: true }).waitFor();
  await settled(s);
  expect(await panel.isVisible()).toBe(true);
  await s.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
}, T);
