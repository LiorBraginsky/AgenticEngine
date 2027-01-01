import { afterAll, afterEach, expect, test } from "bun:test";
import { monthName, type UsageDayRow, type UsageDaysReply, type UsageRow } from "@agentic/contracts";
import { fakeOpenAIFetch } from "../../../../test-setup/model-fakes/fake-openai-fetch.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";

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

async function usagePage(e: Engine) {
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 820, height: 640 });
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByText("Spending", { exact: true }).click();
  return s;
}

test("the page is empty at first and counts a turn the engine really took", async () => {
  const fake = fakeOpenAIFetch([{ text: "Here I am." }]);
  const model = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => fake.fetch(req.url, { method: req.method, headers: req.headers, body: await req.text() }) });
  try {
    const e = (engine = await Engine.start({
      llmProvider: null,
      settings: { version: 1, agent: "default", models: { brain: "openai-compat:fake-model@fake", fast: null, memory: null }, endpoints: { fake: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "generic" } } },
    }));
    const s = await usagePage(e);
    await s.getByText("Nothing yet. Every call to an AI will be counted here.").waitFor();
    expect(await s.getByLabel("Period").isVisible()).toBe(false);
    await e.shot(s, "usage-empty");

    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").fill("hello");
    await main.getByPlaceholder("Ask Engine anything…").press("Enter");
    const line = s.locator(".us-legend li").filter({ hasText: "fake-model" });
    await waitFor("the turn on the page", async () => {
      await s.evaluate("window.dispatchEvent(new Event(\"focus\"))");
      const model = s.getByRole("radio", { name: "Model", exact: true });
      if (await model.isVisible()) await model.click();
      return (await line.count()) === 1 || undefined;
    });
    expect(await line.innerText()).toContain("Free, on this Mac");
    await s.getByText("Nothing cost money in this time.").waitFor();
    await s.getByRole("radio", { name: "List", exact: true }).click();
    expect(await line.locator("small").innerText()).toMatch(/^On this Mac · 1 call · /);
    expect(await s.getByRole("radio", { name: "Month", exact: true }).isChecked()).toBe(true);
    await s.locator("#settings-sidebar").getByText("General", { exact: true }).click();
    expect([await s.getByLabel("Period").isVisible(), await s.getByText("Where it went").isVisible()]).toStrictEqual([false, false]);
  } finally {
    await model.stop(true);
  }
}, T);

const NOW = new Date();
const day = (d: Date): string => `${monthName(d)}-${String(d.getDate()).padStart(2, "0")}`;
const row = (at: Date, model: string, activity: UsageRow["activity"], usd: number, more: Partial<UsageDayRow> = {}): UsageDayRow => ({
  day: day(at), model, provider: "anthropic", activity, billing: "metered", calls: 20, endpoint: null,
  tokens: { input: 96400, output: 12044, cacheRead: 210020, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls: 0 }, ...more,
});
const BEFORE = new Date(NOW.getFullYear(), NOW.getMonth() - 1, 1);
const ROWS = [
  row(NOW, "claude-sonnet-5-5", "task", 1.84), row(NOW, "claude-sonnet-5-5", "conversation", 0.79), row(NOW, "claude-haiku-5-5", "memory", 0.05),
  row(NOW, "claude-haiku-5-5", "task", 0, { calls: 2, cost: { usd: null, unknownCalls: 2 } }),
  row(NOW, "gemma4:e4b", "conversation", 0, { provider: "openai-compat", endpoint: "ollama", billing: "local" }),
  row(BEFORE, "claude-sonnet-5-5", "task", 3),
];

test("the chart says each day to the pointer and to the keyboard, the list tells the same numbers, and it all fits a small window", async () => {
  const e = (engine = await Engine.start());
  await e.context.clock.setFixedTime(NOW);
  const asked: (string | null)[] = [];
  await e.context.route((u) => u.pathname === "/settings/usage", (route) => {
    asked.push(new URL(route.request().url()).searchParams.get("by"));
    const json: UsageDaysReply = { since: BEFORE.getTime(), rows: ROWS };
    return route.fulfill({ json });
  });
  const s = await usagePage(e);
  await s.getByText("About $2.68 in ").waitFor();
  const tip = s.locator(".ds-bars-tip");
  const today = s.getByRole("img", { name: new RegExp(`^${NOW.toLocaleDateString("en-US", { month: "long", day: "numeric" })}: `) });
  expect(await tip.isVisible()).toBe(false);
  await today.hover({ position: { x: 3, y: 150 } });
  const said = (await tip.innerText()).split("\n").filter((t) => t !== "");
  expect(said.slice(1)).toStrictEqual(["$2.68", "Tasks", "$1.84", "Conversation", "$0.79", "Memory", "$0.05", "plus 2 calls with unknown cost"]);
  await e.shot(s, "usage");
  await s.mouse.move(0, 0);
  await tip.waitFor({ state: "hidden" });
  await s.getByRole("radio", { name: "Month", exact: true }).focus();
  await s.keyboard.press("Tab");
  expect(await today.evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
  expect((await tip.innerText()).split("\n").filter((t) => t !== "")).toStrictEqual(said);
  await s.keyboard.press("Escape");
  await tip.waitFor({ state: "hidden" });
  await s.emulateMedia({ colorScheme: "dark" });
  await e.shot(s, "usage-dark");
  await s.emulateMedia({ colorScheme: "light" });

  await s.getByRole("radio", { name: "Year", exact: true }).click();
  const all = s.locator(".us-all strong");
  await all.getByText("$5.68", { exact: true }).waitFor();
  await s.getByRole("radio", { name: "List", exact: true }).click();
  const months = await s.locator(".us-list tbody tr").allInnerTexts();
  expect(months.map((t) => t.split("\t").at(-1)?.trim())).toStrictEqual(["$2.68\nplus 2 calls with unknown cost", "$3.00"]);
  await e.shot(s, "usage-list");
  expect(asked).toStrictEqual(["day"]);
  await s.setViewportSize({ width: 640, height: 480 });
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
  await e.shot(s, "usage-small");
}, T);

test("the list keeps the day and the sum in sight in a narrow window, and every day of the month is on the page", async () => {
  const e = (engine = await Engine.start());
  await e.context.clock.setFixedTime(NOW);
  const days = new Date(NOW.getFullYear(), NOW.getMonth() + 1, 0).getDate();
  const names = ["claude-sonnet-5-5", "claude-opus-5-6", "claude-haiku-5-5", "a-model-with-a-long-name", "gpt-6-luna", "gemini-neon", "grok-5"];
  const rows = Array.from({ length: days }, (_, i) => names.map((model, n) => row(new Date(NOW.getFullYear(), NOW.getMonth(), i + 1), model, (["task", "conversation", "memory"] as const)[n % 3]!, 107.25 - n)))
    .flat().concat(row(new Date(NOW.getFullYear(), NOW.getMonth(), days), "claude-haiku-5-5", "memory", 0, { calls: 2, cost: { usd: null, unknownCalls: 2 } }));
  await e.context.route((u) => u.pathname === "/settings/usage", (route) => route.fulfill({ json: { since: BEFORE.getTime(), rows } satisfies UsageDaysReply }));
  const s = await usagePage(e);
  await s.getByRole("radio", { name: "List", exact: true }).click();
  const box = s.locator(".us-scroll");
  const drawn = (): Promise<unknown> => box.evaluate((n) => new Promise((done) => n.ownerDocument.defaultView!.requestAnimationFrame(() => n.ownerDocument.defaultView!.requestAnimationFrame(done))));
  const outside = (): Promise<string[]> => box.evaluate((n) => {
    const own = n.getBoundingClientRect();
    return [...n.querySelectorAll("tr > :is(:first-child, :last-child)")].filter((c) => {
      const at = c.getBoundingClientRect();
      const top = n.ownerDocument.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
      return at.left < own.left - 0.5 || at.right > own.right + 0.5 || (top !== null && n.contains(top) && !c.contains(top));
    }).map((c) => c.textContent ?? "");
  });
  for (const width of [640, 720]) {
    await s.setViewportSize({ width, height: 480 });
    for (const by of ["Work", "Model", "Service"]) {
      await s.getByRole("radio", { name: by, exact: true }).click();
      await drawn();
      for (const left of [0, 9999]) {
        await box.evaluate((n, to) => { n.scrollLeft = to; }, left);
        expect({ width, by, left, outside: await outside() }).toStrictEqual({ width, by, left, outside: [] });
      }
    }
  }
  expect(await box.evaluate((n) => n.scrollHeight - n.clientHeight)).toBe(0);
  expect(await s.locator(".us-list tbody tr").count()).toBe(days);
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
  await e.shot(s, "usage-list-small");
}, T);
