import { afterAll, afterEach, expect, test } from "bun:test";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";
import { lastUserText, ScriptedModel } from "./safety-net/scripted-model.js";
import { localModelSettings } from "./safety-net/harness.js";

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

async function start(claimsFirst = false) {
  model = new ScriptedModel((req) =>
    claimsFirst && lastUserText(req).startsWith("(A note from the app") && req.messages.at(-1)?.role !== "tool"
      ? { toolCalls: [{ name: "add_language", arguments: { language: "pl" } }] }
    : !claimsFirst && lastUserText(req) === "Add Polish" && req.messages.at(-1)?.role !== "tool"
      ? { toolCalls: [{ name: "add_language", arguments: { language: "pl" } }] }
      : { text: "Press Add in the window." });
  const e = (engine = await Engine.start({
    llmProvider: null,
    env: { AGENTIC_MODEL_TOOLS: "1", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0" },
    settings: { version: 1, ...localModelSettings(model.baseUrl), voice: { enabled: true, tts: { languages: { en: "pokka" } } } },
  }));
  e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings"]);
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const widget = await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  const languages = (): string[] => Object.keys((JSON.parse(e.readData("settings.json") ?? "{}") as { voice: { tts: { languages: object } } }).voice.tts.languages);
  const askForPolish = async (): Promise<void> => {
    await main.locator("#query-input").fill("Add Polish");
    await main.locator("#query-input").press("Enter");
  };
  const windowEvent = (name: "focus" | "blur"): Promise<void> => main.evaluate((n) => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event(n)); }, name);
  return { e, widget, main, languages, askForPolish, windowEvent };
}

test("asked to add a language, Engine opens a window; only its button adds it, then one short line stays for a moment", async () => {
  const { e, widget, languages, askForPolish } = await start();
  await askForPolish();
  const card = widget.locator(".rule-note");
  await card.getByText("Add Polish to your languages").waitFor();
  expect(languages()).toEqual(["en"]);
  await e.shot(widget, "add-language-window");

  await card.getByRole("button", { name: "Add", exact: true }).click();
  const said = widget.getByText("Polish added", { exact: true });
  await said.waitFor();
  expect(languages().sort()).toEqual(["en", "pl"]);
  await e.shot(widget, "language-added");
  await said.hover();
  await widget.mouse.move(0, 0);
  await waitFor("the line to leave by itself", async () => (await said.count()) === 0 || undefined);
}, 60_000);

test("a card left in the palette comes in the window when the language is asked for again", async () => {
  const { widget, main, askForPolish, windowEvent } = await start();
  await windowEvent("focus");
  await askForPolish();
  await main.locator(".rule-note").waitFor();
  expect(await widget.locator(".rule-note").count()).toBe(0);
  await windowEvent("blur");
  await askForPolish();
  const card = widget.locator(".rule-note");
  await card.waitFor();
  await waitFor("the palette to let the card go", async () => (await main.locator(".rule-note").count()) === 0 || undefined);
  await card.getByRole("button", { name: "Add", exact: true }).click();
  await widget.getByText("Polish added", { exact: true }).waitFor();
}, 60_000);

test("a card waiting in the window comes to the palette with the next message, and its answer leaves none behind", async () => {
  const { widget, main, languages, askForPolish, windowEvent } = await start();
  await askForPolish();
  await widget.locator(".rule-note").waitFor();
  await windowEvent("focus");
  await main.locator("#query-input").fill("Hello");
  await main.locator("#query-input").press("Enter");
  await main.locator(".rule-note").getByRole("button", { name: "Add", exact: true }).click();
  await main.getByText("Polish added", { exact: true }).waitFor();
  await waitFor("the window to let the card go", async () => (await widget.locator(".rule-note").count()) === 0 || undefined);
  expect(languages().sort()).toEqual(["en", "pl"]);
}, 60_000);

test("a model that only says it opened the window is told that none is open, and then the window comes", async () => {
  const { widget, askForPolish } = await start(true);
  await askForPolish();
  await widget.locator(".rule-note").getByText("Add Polish to your languages").waitFor();
}, 60_000);
