import { afterAll, afterEach, expect, test } from "bun:test";
import type { UsageReply, UsageRow } from "@agentic/contracts";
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
    expect(await s.getByLabel("Period").count()).toBe(0);
    await e.shot(s, "usage-empty");

    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").fill("hello");
    await main.getByPlaceholder("Ask Engine anything…").press("Enter");
    const line = s.getByRole("row", { name: /^fake-model On this Mac/ });
    await waitFor("the turn in the table", async () => {
      await s.evaluate("window.dispatchEvent(new Event(\"focus\"))");
      return (await line.count()) === 1 || undefined;
    });
    expect(await line.innerText()).toContain("Free, on this Mac");
    await s.getByText("What it went on").waitFor();
    expect(await s.getByRole("radio", { name: "30 days" }).isChecked()).toBe(true);
    await s.locator("#settings-sidebar").getByText("General", { exact: true }).click();
    expect([await s.getByLabel("Period").isVisible(), await s.getByText("What it went on").isVisible()]).toStrictEqual([false, false]);
  } finally {
    await model.stop(true);
  }
}, T);

const row = (model: string, provider: string, activity: UsageRow["activity"], billing: UsageRow["billing"], calls: number, [input, output, cacheRead, cacheWrite]: [number, number, number, number], usd: number | null, unknown = 0): UsageRow => ({
  model, provider, activity, billing, calls, endpoint: billing === "local" ? "ollama" : null,
  tokens: { input, output, cacheRead, cacheWrite, unknownCalls: unknown }, cost: { usd, unknownCalls: unknown },
});
const FREE = [
  row("gpt-6.2-sol", "chatgpt", "task", "plan", 18, [96400, 12044, 210020, 0], null),
  row("gemma4:e4b", "openai-compat", "conversation", "local", 12, [38120, 4410, 0, 0], 0),
];
const FULL = [
  row("claude-sonnet-5-5", "anthropic", "task", "metered", 61, [412880, 58214, 1904112, 96400], 1.84, 2),
  row("claude-sonnet-5-5", "anthropic", "conversation", "metered", 96, [188240, 21930, 640220, 51200], 0.79),
  row("claude-sonnet-5-5", "anthropic", "ritual", "metered", 9, [20410, 3120, 41200, 0], 0.08),
  row("claude-haiku-5-5", "anthropic", "memory", "metered", 104, [331904, 40118, 0, 0], 0.05),
  ...FREE,
];

test("the overview fits the window, says more on a bar, and follows the period", async () => {
  const e = (engine = await Engine.start());
  const asked: (string | null)[] = [];
  await e.context.route((u) => u.pathname === "/settings/usage", (route) => {
    const from = new URL(route.request().url()).searchParams.get("from");
    asked.push(from);
    const json: UsageReply = { since: Date.UTC(2026, 11, 24, 12), rows: from === null ? FREE : FULL };
    return route.fulfill({ json });
  });
  const s = await usagePage(e);
  await s.getByText("About $2.76").waitFor();
  const table = s.locator(".us-scroll");
  expect(await table.evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
  const tasks = s.locator('[data-kind="task"]');
  expect(await tasks.getByRole("tooltip").isVisible()).toBe(false);
  await tasks.focus();
  await s.keyboard.press("Shift+Tab");
  await s.keyboard.press("Tab");
  await tasks.getByRole("tooltip").waitFor();
  expect(await tasks.getByRole("tooltip").innerText()).toBe("79 calls · 2,790,070 tokens, 2 calls unknown");
  await e.shot(s, "usage");
  await s.emulateMedia({ colorScheme: "dark" });
  await e.shot(s, "usage-dark");
  await s.emulateMedia({ colorScheme: "light" });
  await s.locator("#settings-main").evaluate((n) => { n.scrollTop = n.scrollHeight; });
  await e.shot(s, "usage-table");

  await s.getByRole("radio", { name: "All time" }).click();
  await s.locator(".us-total").getByText("In your plan or free").waitFor();
  expect([typeof asked[0], asked.at(-1)]).toStrictEqual(["string", null]);
  await e.shot(s, "usage-free");
  await s.setViewportSize({ width: 640, height: 480 });
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
  await e.shot(s, "usage-small");
}, T);
