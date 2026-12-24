import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";
import { hasToolResult, lastUserText, ScriptedModel } from "./safety-net/scripted-model.js";
import { localModelSettings } from "./safety-net/harness.js";

const T = 60_000;
let engine: Engine | undefined;
let model: ScriptedModel | undefined;

afterEach(async () => {
  const errors = [...(engine?.pageErrors ?? [])].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
  await engine?.stop();
  await model?.stop();
  engine = undefined;
  model = undefined;
  expect(errors).toEqual([]);
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

type Save = Record<string, unknown>;

async function start(facts: "on" | "off", saves: Record<string, Save>): Promise<{ e: Engine; main: Page; ask(text: string): Promise<void> }> {
  model = new ScriptedModel((req) => {
    const save = saves[lastUserText(req)];
    return save === undefined || hasToolResult(req) ? { text: `Answer to ${lastUserText(req)}` } : { toolCalls: [{ name: "memory_remember", arguments: save }] };
  });
  const e = (engine = await Engine.start({ llmProvider: null, env: { AGENTIC_MODEL_TOOLS: "1" }, settings: { version: 1, ...localModelSettings(model.baseUrl), memory: { facts, summaries: "off", since: null } } }));
  e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings"]);
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
  const ask = async (text: string): Promise<void> => {
    await main.locator("#query-input").fill(text);
    await main.locator("#query-input").press("Enter");
    await main.locator(".pl-chat .feed-engine:not(.feed-live)", { hasText: `Answer to ${text}` }).waitFor();
  };
  return { e, main, ask };
}

async function factsKept(e: Engine): Promise<string[]> {
  const r = await fetch(`http://127.0.0.1:${e.port}/memory/facts`, { headers: { authorization: `Bearer ${e.token}` } });
  return ((await r.json()) as { facts: { fact: string }[] }).facts.map((f) => f.fact);
}

test("memory switched off in Settings: from the next message on, only what the person asks to remember is saved and shown", async () => {
  const { e, main, ask } = await start("on", {
    "my cat is Rudy": { fact: "Cat: Rudy" },
    "my dog is Rex": { fact: "Dog: Rex" },
    "remember my bird is Kiki": { fact: "Bird: Kiki", request: "remember" },
  });
  await ask("my cat is Rudy");
  expect(await factsKept(e)).toEqual(["Cat: Rudy"]);
  const settings = await e.open("settings", "settings.html");
  await settings.locator("#settings-sidebar").getByText("Privacy", { exact: true }).click();
  await settings.locator('input[name="memory-facts"]').uncheck();
  await waitFor("the switch saved", () => (JSON.parse(e.readData("settings.json")!) as { memory: { facts: string } }).memory.facts === "off" || undefined);

  await ask("my dog is Rex");
  expect(await factsKept(e)).toEqual(["Cat: Rudy"]);
  await ask("remember my bird is Kiki");
  expect((await factsKept(e)).sort()).toEqual(["Bird: Kiki", "Cat: Rudy"]);
  const row = (text: string) => main.locator(".pl-chat .feed-engine", { hasText: `Answer to ${text}` }).locator(".feed-acts");
  await row("remember my bird is Kiki").waitFor();
  expect(await row("my cat is Rudy").innerText()).toContain("Remembered 1 fact");
  expect(await row("my dog is Rex").count()).toBe(0);
  await e.shot(main, "memory-off");
}, T);

test("Remembered in the history leads to the fact, also to a changed one, and says so when the fact is gone", async () => {
  const { e, main, ask } = await start("on", {
    "my cat is Rudy": { fact: "Cat: Rudy" },
    "it is Max now": { fact: "Cat: Max", replaces_ordinal: 1, expected_text: "Cat: Rudy" },
  });
  await ask("my cat is Rudy");
  await ask("it is Max now");
  await main.keyboard.press("Escape");
  await main.locator(".pl-item-title", { hasText: /^Memory/ }).first().click();
  const history = main.locator(".mem-feed");
  const row = (text: string) => history.locator(".feed-engine", { hasText: `Answer to ${text}` });
  await main.locator('[data-section="history"]').click();
  await row("my cat is Rudy").locator(".feed-acts-toggle").click();
  await row("my cat is Rudy").getByText("This fact was changed or deleted later").waitFor();
  await row("it is Max now").locator(".feed-acts-toggle").click();
  expect(await row("it is Max now").locator(".feed-act-undo").count()).toBe(0);
  await e.shot(main, "remembered-changed");
  await row("it is Max now").locator(".feed-act-fact").click();
  expect(await main.locator(".fact-opened .fact-text").innerText()).toBe("Cat: Max");

  await main.locator(".act-forget").click();
  await main.locator(".act-forget").click();
  await main.getByText("Engine does not know any facts about you yet.").waitFor();
  await main.locator(".pl-mem-back").click();
  await main.locator('[data-section="history"]').click();
  await row("it is Max now").getByText("This fact was changed or deleted later").waitFor();
}, T);
