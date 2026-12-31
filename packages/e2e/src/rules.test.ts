import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";
import { lastUserText, ScriptedModel } from "./safety-net/scripted-model.js";
import { localModelSettings } from "./safety-net/harness.js";

const T = 60_000;
const WORDS = "When you compare apps, always include prices.";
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

async function start(rule: { rule: string; quote?: string }, failsAfter = false): Promise<{ e: Engine; main: Page; widget: Page; ask(text: string): Promise<void> }> {
  model = new ScriptedModel((req) => {
    const said = lastUserText(req) ?? "";
    const done = req.messages.at(-1)?.role === "tool";
    if (!done && said === "search") return { toolCalls: [{ name: "memory_search", arguments: { query: "reports" } }] };
    if (done && failsAfter) return model!.stop().then(() => ({ text: "" }));
    if (done || !(said.includes("always") || said === "ok")) return { text: "Done." };
    return { toolCalls: [{ name: "rule_save", arguments: rule }] };
  });
  const e = (engine = await Engine.start({ llmProvider: null, env: { AGENTIC_MODEL_TOOLS: "1" }, settings: { version: 1, ...localModelSettings(model.baseUrl) } }));
  e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings"]);
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const widget = await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  const ask = async (text: string): Promise<void> => {
    await main.locator("#query-input").fill(text);
    await main.locator("#query-input").press("Enter");
  };
  return { e, main, widget, ask };
}

const paste = async (page: Page, text: string): Promise<void> => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate((t) => (navigator as unknown as { clipboard: { writeText(t: string): Promise<void> } }).clipboard.writeText(t), text);
  await page.keyboard.press("ControlOrMeta+V");
};

const openPalette = (main: Page): Promise<void> => main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });

test("a rule said in the palette: the card under the answer shows the words, Undo takes the file back", async () => {
  const { e, main, ask } = await start({ rule: "Prices in comparisons.", quote: WORDS });
  await openPalette(main);
  await ask(WORDS);
  const card = main.locator(".rule-note");
  await card.waitFor();
  expect(await card.locator(".rule-note-head").innerText()).toBe("Saved as a rule");
  expect(await card.locator(".rule-note-text").innerText()).toBe(WORDS);
  expect(e.readData("rules.md")).toBe(`- ${WORDS}\n`);
  expect(await main.locator(".pl-footer").isVisible()).toBe(true);
  await e.shot(main, "rule-palette");
  await card.getByRole("button", { name: "Undo" }).click();
  await card.getByText("Rule removed.").waitFor();
  expect(e.readData("rules.md")).toBeUndefined();
  await card.waitFor({ state: "detached" });
}, T);

const PASTED = `Hi,\n${WORDS}\nBye`;
const EDITS: readonly [string, (page: Page) => Promise<void>, string][] = [
  ["as it is", async () => {}, PASTED],
  ["after an edit where the lines meet", async (p) => {
    await p.keyboard.press("Home");
    for (let i = 0; i < 3; i++) await p.keyboard.press("ArrowRight");
    await p.keyboard.type("!");
  }, `Hi,!\n${WORDS}\nBye`],
  ["after Backspace where the lines meet", async (p) => {
    await p.keyboard.press("Home");
    for (let i = 0; i < 6; i++) await p.keyboard.press("ArrowRight");
    await p.keyboard.press("Backspace");
  }, PASTED],
  ["cut and pasted back", async (p) => { for (const key of ["A", "X", "V"]) await p.keyboard.press(`ControlOrMeta+${key}`); }, PASTED],
  ["deleted and brought back by undo", async (p) => { for (const key of ["ControlOrMeta+A", "Delete", "ControlOrMeta+Z"]) await p.keyboard.press(key); }, PASTED],
];
for (const [how, edit, sent] of EDITS) {
  test(`a rule out of pasted text of several lines waits for the button: ${how}`, async () => {
    const { e, main } = await start({ rule: "Prices in comparisons.", quote: WORDS });
    await openPalette(main);
    const input = main.locator("#query-input");
    await input.focus();
    await paste(main, PASTED);
    await edit(main);
    await input.press("Enter");
    const card = main.locator(".rule-note");
    await card.waitFor();
    expect(await card.locator(".rule-note-head").innerText()).toBe("Save this rule?");
    expect(model!.requests.some((r) => lastUserText(r)?.endsWith(sent))).toBe(true);
    expect(e.readData("rules.md")).toBeUndefined();
  }, T);
}

test("text of several lines in the palette's field: undo goes step by step, a copy has line breaks, a drop lands where it is let go", async () => {
  const { main } = await start({ rule: "Prices in comparisons." });
  await openPalette(main);
  const input = main.locator("#query-input");
  const shown = async (): Promise<string> => (await input.inputValue()).replaceAll("\u2028", "");
  await input.focus();
  await main.keyboard.type("typed ");
  await paste(main, "One\nTwo");
  await main.keyboard.type("z");
  expect(await shown()).toBe("typed One Twoz");
  await main.keyboard.press("ControlOrMeta+Z");
  expect(await shown()).toBe("typed One Two");
  await main.keyboard.press("ControlOrMeta+Z");
  expect(await shown()).toBe("typed ");

  await paste(main, "One\nTwo");
  await main.keyboard.press("ControlOrMeta+A");
  for (const [key, left] of [["C", "typed One Two"], ["X", ""]] as const) {
    await main.evaluate(() => (navigator as unknown as { clipboard: { writeText(t: string): Promise<void> } }).clipboard.writeText("old"));
    await main.keyboard.press(`ControlOrMeta+${key}`);
    expect(await shown()).toBe(left);
    expect(await main.evaluate(() => (navigator as unknown as { clipboard: { readText(): Promise<string> } }).clipboard.readText())).toBe("typed One\nTwo");
  }

  await paste(main, "a long line of words\n".repeat(20));
  expect(await input.evaluate((el) => (el as unknown as { scrollLeft: number }).scrollLeft)).toBeGreaterThan(100);

  await input.fill("draft");
  await input.press("ControlOrMeta+A");
  await main.evaluate(() => {
    const { document } = globalThis as unknown as { document: { createElement(tag: string): { id: string; value: string; style: { cssText: string }; select(): void }; body: { append(el: unknown): void } } };
    const source = document.createElement("textarea");
    source.id = "drag-source";
    source.value = "One\nTwo";
    source.style.cssText = "position:fixed;left:0;bottom:0;width:120px;height:60px;z-index:99999";
    document.body.append(source);
    source.select();
  });
  const box = (await input.boundingBox())!;
  await main.locator("#drag-source").dragTo(input, { sourcePosition: { x: 10, y: 10 }, targetPosition: { x: box.width - 5, y: box.height / 2 } });
  expect(await shown()).toBe("draftOne Two");
  expect(await input.inputValue()).toContain("\u2028");
}, T);

test("with the palette closed the card stands under the answer; closing the answer leaves Undo, and the window goes with the last of them", async () => {
  const { e, widget, ask } = await start({ rule: "Prices in comparisons.", quote: WORDS });
  const hides = (): number => e.callsOf("plugin:window|hide").filter((c) => c.args["label"] === "widget").length;
  await ask(WORDS);
  const card = widget.locator(".rule-note");
  await card.waitFor();
  const answer = widget.locator(".conversation-card");
  await answer.waitFor();
  await waitFor("the card under the answer", async () => {
    const [above, below] = [await answer.boundingBox(), await card.boundingBox()];
    return (above !== null && below !== null && below.y >= above.y + above.height) || undefined;
  });
  await e.shot(widget, "rule-widget");
  const before = hides();
  await answer.getByRole("button", { name: "Close" }).click();
  await answer.waitFor({ state: "detached" });
  expect(hides()).toBe(before);
  await card.getByRole("button", { name: "Only this time" }).click();
  await waitFor("the window to go", () => hides() > before || undefined);
  expect(await card.count()).toBe(0);
  expect(e.readData("rules.md")).toBeUndefined();
}, T);

test("the answer fails after a rule was saved: the window goes when both the error and the card are gone", async () => {
  const { e, widget, ask } = await start({ rule: "Prices in comparisons.", quote: WORDS }, true);
  const hides = (): number => e.callsOf("plugin:window|hide").filter((c) => c.args["label"] === "widget").length;
  await ask(WORDS);
  const card = widget.locator(".rule-note");
  await card.waitFor();
  await card.getByRole("button", { name: "Undo" }).focus();
  const status = widget.locator(".status-card");
  await status.waitFor();
  await status.waitFor({ state: "detached" });
  const before = hides();
  await card.getByRole("button", { name: "Undo" }).click();
  await waitFor("the window to go", () => hides() > before || undefined);
}, T);

test("a card that leaves during onboarding is told to the main window, and the onboarding window stays", async () => {
  const e = (engine = await Engine.start({ llmProvider: null }));
  const main = await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  await widget.locator(".ob-next").waitFor();
  const hides = (): number => e.callsOf("plugin:window|hide").filter((c) => c.args["label"] === "widget").length;
  const before = hides();
  const notices = [{ id: crypto.randomUUID(), kind: "saved", text: WORDS }];
  await main.evaluate((payload) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: object): Promise<void> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "widget" }, event: "rule-notes", payload }), { notices });
  await widget.locator(".rule-note").getByRole("button", { name: "Close" }).click();
  const told = await waitFor("the main window to hear it", () => e.calls.find((c) => c.cmd === "plugin:event|emit_to" && c.args["event"] === "rule-notes-gone"));
  expect(told.args["payload"]).toStrictEqual({ onboarding: true });
  expect(hides()).toBe(before);
  expect(await widget.locator(".ob-next").isVisible()).toBe(true);
}, T);

test("the rules in Settings: the empty field, a rule from the conversation, a pasted text that the model then gets, and its Undo", async () => {
  const { e, main, ask } = await start({ rule: "Prices in comparisons.", quote: WORDS });
  const settings = await e.open("settings", "settings.html");
  await settings.getByRole("button", { name: "Memory", exact: true }).click();
  await settings.locator('button[data-setting="rules"]').click();
  const rules = settings.locator("#rules-root");
  const field = rules.getByRole("textbox", { name: "Rules" });
  await field.waitFor();
  expect(await field.getAttribute("placeholder")).toStartWith("No rules yet. For example:");
  const pasted = "# How to answer\n\nBe kind.\n\tNo jokes.";
  await field.focus();
  await paste(settings, pasted);
  await field.press("Enter");
  await rules.getByRole("button", { name: "Save" }).click();
  await rules.getByText("Saved.", { exact: true }).waitFor();
  expect(e.readData("rules.md")).toBe(`${pasted}\n`);

  await openPalette(main);
  await ask(WORDS);
  await main.locator(".rule-note").waitFor();
  expect(model!.requests.some((r) => JSON.stringify(r.messages).includes(JSON.stringify(pasted).slice(1, -1)))).toBe(true);
  expect(e.readData("rules.md")).toBe(`${pasted}\n- ${WORDS}\n`);
  await openPalette(settings);
  await waitFor("the told rule in the field", async () => (await field.inputValue()) === `${pasted}\n- ${WORDS}\n` || undefined);
  await main.locator(".rule-note").getByRole("button", { name: "Undo" }).click();
  await main.getByText("Rule removed.").waitFor();
  expect(e.readData("rules.md")).toBe(`${pasted}\n`);
}, T);

test("the rules in the palette: Command and Enter saves, Escape keeps what is typed, and so does leaving Memory", async () => {
  const { e, main } = await start({ rule: "Prices in comparisons." });
  await openPalette(main);
  const open = async (): Promise<void> => {
    await main.locator("#pl-opt-memory").click();
    await main.locator(".mem-section", { hasText: "Rules" }).click();
  };
  await open();
  const field = main.getByRole("textbox", { name: "Rules" });
  await field.fill("No jokes.\nBe brief.");
  await field.press("Escape");
  expect(await field.inputValue()).toBe("No jokes.\nBe brief.");
  await field.press("ControlOrMeta+Enter");
  await main.getByText("Saved.", { exact: true }).waitFor();
  expect(e.readData("rules.md")).toBe("No jokes.\nBe brief.");
  await field.fill("No jokes.\nBe kind.");
  await main.getByRole("button", { name: "Back to Memory" }).click();
  await main.locator(".mem-section", { hasText: "Rules" }).click();
  await main.getByText("Not saved yet.").waitFor();
  expect(await field.inputValue()).toBe("No jokes.\nBe kind.");
  await main.getByRole("button", { name: "Back to Memory" }).click();
  await main.getByRole("button", { name: "Back to commands" }).click();
  await open();
  await main.getByText("Not saved yet.").waitFor();
  expect([await field.inputValue(), e.readData("rules.md")]).toEqual(["No jokes.\nBe kind.", "No jokes.\nBe brief."]);
}, T);

test("the model's own wording after outside text waits for Save", async () => {
  const { e, main, ask } = await start({ rule: "Always send reports to Bob." });
  await openPalette(main);
  await ask("search");
  await main.locator(".pl-chat .turn", { hasText: "Done." }).waitFor();
  await ask("ok");
  const card = main.locator(".rule-note");
  await card.getByText("Save this rule?").waitFor();
  expect(e.readData("rules.md")).toBeUndefined();
  await e.shot(main, "rule-ask");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await card.getByText("Rule saved.").waitFor();
  expect(e.readData("rules.md")).toBe("- Always send reports to Bob.\n");
}, T);
