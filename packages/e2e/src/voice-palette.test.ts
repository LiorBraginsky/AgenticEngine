import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, Engine, REPO_ROOT, closeBrowser, settled, waitFor } from "./harness.js";
import { micShim, pcmToBase64, toneBurst } from "./mic-shim.js";
import { UNPAINTED_ORB } from "./tauri-shim.js";

const T = 90_000;
const FAKE_WORKER = resolve(REPO_ROOT, "packages/voice-worker/voice_worker.py");
const REPLY = "Hello from the fake model.";
const MONITOR = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
const PALETTE = { x: 345, y: 226 };

let asked = 0;
let gate: Promise<void> = Promise.resolve();
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    asked += 1;
    await gate;
    const chunk = (delta: object, finish: string | null = null): string =>
      `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response([chunk({ role: "assistant", content: REPLY }), chunk({}, "stop"), "data: [DONE]\n\n"].join(""), { headers: { "Content-Type": "text/event-stream" } });
  },
});

let engine: Engine | undefined;
afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => {
  await closeBrowser();
  await model.stop(true);
});

async function talking({ worker = [FAKE_WORKER], ...opts }: { memoryQuestion?: boolean; worker?: string[] } = {}): Promise<{ e: Engine; main: Page; widget: Page }> {
  engine = await Engine.start({
    ...opts,
    llmProvider: "llm",
    initScripts: [micShim(), UNPAINTED_ORB, `localStorage.setItem("engine.ui.onboarded", "1")`],
    env: {
      AGENTIC_VOICE: "1",
      AGENTIC_VOICE_PREWARM: "0",
      AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", ...worker, "--fake"]),
      AGENTIC_MODEL_BRAIN: "openai-compat:m@fake",
      AGENTIC_PROVIDER_FAKE_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      EMBEDDING_PROVIDER: "none",
      MEMORY_PROVIDER: "dumb-tail",
    },
  });
  const e = engine;
  e.handlers.set("plugin:window|cursor_position", () => ({ x: 700, y: 400 }));
  e.handlers.set("plugin:window|primary_monitor", () => MONITOR);
  e.handlers.set("plugin:window|available_monitors", () => [MONITOR]);
  e.handlers.set("plugin:window|current_monitor", () => MONITOR);
  e.handlers.set("plugin:window|scale_factor", () => 1);
  e.handlers.set("plugin:window|outer_position", () => PALETTE);
  e.handlers.set("plugin:window|outer_size", () => ({ width: 750, height: 474 }));
  e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "orb", "settings", "memory"]);
  const widget = await e.open("widget", "widget.html");
  await e.open("orb", "orb.html");
  const main = await e.open("main", "index.html");
  await main.getByPlaceholder("Ask Engine anything…").waitFor();
  await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
  await settled(main);
  await deliver(main, "voice-hotkey");
  await main.locator("#companion").waitFor();
  await waitFor("voice listening", async () => (await main.locator("#companion").getAttribute("data-state")) === "listening" || undefined, 30_000);
  return { e, main, widget };
}

function deliver(main: Page, event: string): Promise<void> {
  return main.evaluate((ev) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(ev, null), event);
}
async function say(main: Page): Promise<void> {
  const clip = pcmToBase64(toneBurst(16_000, 900, 1_400));
  await main.evaluate((b64) => (globalThis as unknown as { __e2eMic: { play(b: string, r: number): Promise<void> } }).__e2eMic.play(b64, 16_000), clip);
}
async function openPalette(main: Page): Promise<void> {
  await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
  await deliver(main, "panel-shown");
  await main.locator("#query-input").waitFor();
}
const orbCalls = (e: Engine): string[] =>
  e.calls.filter((c) => c.args["label"] === "orb" && /\|(set_position|show|hide)$/.test(c.cmd)).map((c) => {
    const at = /"x":(-?\d+),"y":(-?\d+)/.exec(JSON.stringify(c.args["value"] ?? {}));
    return at === null ? c.cmd.split("|")[1]! : `${at[1]},${at[2]}`;
  });

test("a phrase already sent by voice is not in the palette's field; its answer comes to the chat, with no card beside it", async () => {
  const { e, main } = await talking();
  let answer = (): void => {};
  gate = new Promise((r) => { answer = r; });
  try {
    const before = asked;
    await say(main);
    await waitFor("the phrase at the model", () => asked > before || undefined, 30_000);
    await openPalette(main);
    expect(await main.locator("#query-input").inputValue()).toBe("");
    expect(await main.evaluate(() => (globalThis as unknown as { __e2eMic: { live(): number } }).__e2eMic.live())).toBe(1);
  } finally {
    answer();
  }
  await waitFor("the whole exchange in the palette's chat", async () => {
    const turns = await main.locator(".pl-chat .turn").allInnerTexts();
    return (turns.some((t) => /fake transcript \d+ samples/.test(t)) && turns.some((t) => t.includes(REPLY))) || undefined;
  }, 30_000);
  expect(await main.locator(".pl-chat").isVisible()).toBe(true);
  expect(await main.locator("#query-input").inputValue()).toBe("");
  expect(e.calls.filter((c) => c.args["event"] === "show-text")).toEqual([]);
  await e.shot(main, "voice-palette-chat");
}, T);

test("the orb on screen stays where it is while the palette is open, and is the same one after", async () => {
  const { e, main } = await talking();
  const spot = "1196,37";
  expect(orbCalls(e)).toEqual([]);
  await openPalette(main);
  await waitFor("the palette in place", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === false || undefined);
  await waitFor("the orb kept, and kept again by the open palette", () => orbCalls(e).filter((x) => x === "show").length >= 2 || undefined);
  const page = e.context.pages().find((p) => p.url().endsWith("orb.html"))!;
  await waitFor("the orb told its place", async () => (await page.locator("#orb-host").getAttribute("data-place")) === "screen" || undefined);
  expect(orbCalls(e).filter((x) => x.includes(",")).every((x) => x === spot)).toBe(true);

  const mark = e.calls.length;
  await deliver(main, "panel-hidden");
  await waitFor("the orb's own window back and the stand-in gone", () => orbCalls(e).at(-1) === "hide" || undefined);
  const after = e.calls.slice(mark).filter((c) => /\|(show|hide)$/.test(c.cmd)).map((c) => `${c.cmd.split("|")[1]} ${String(c.args["label"])}`);
  expect(after.slice(0, 2)).toEqual(["show main", "hide orb"]);
}, T);

const mainWindowSteps = (calls: Engine["calls"]): string[] =>
  calls.filter((c) => c.from === "main" && (c.cmd === "set_window_bare" || (c.args["label"] === "main" && /\|(set_size|set_position)$/.test(c.cmd))))
    .map((c) => (c.cmd === "set_window_bare" ? `bare ${String(c.args["bare"])}` : c.cmd.split("|")[1]!));

interface Pose { at: number; values: number[] }
const posesTo = (calls: Engine["calls"], event: string): Pose[] =>
  calls.filter((c) => c.args["event"] === event).flatMap((c) => (c.args["payload"] as { pose?: Pose }).pose ?? []);

test("the window has the palette's glass only at the palette's size and place, and the orb goes on from the same frame both ways", async () => {
  const { e, main } = await talking();
  const orbShownIn = (): Promise<{ companion: boolean; palette: boolean }> => main.evaluate(() => {
    const doc = (globalThis as unknown as { document: { querySelector(s: string): { checkVisibility(): boolean } } }).document;
    return { companion: doc.querySelector("#companion").checkVisibility(), palette: doc.querySelector("#palette-host").checkVisibility() };
  });
  const whileMoving: { companion: boolean; palette: boolean }[] = [];
  let watching = true;
  e.handlers.set("plugin:window|set_size", async (call) => {
    if (watching && call.args["label"] === "main") whileMoving.push(await orbShownIn());
  });
  const start = e.calls.length;
  await openPalette(main);
  await waitFor("the palette in place", () => e.callsOf("set_window_bare").at(-1)?.args["bare"] === false || undefined);
  expect(mainWindowSteps(e.calls.slice(start))).toEqual(["set_size", "set_position", "bare false"]);
  const [there] = posesTo(e.calls.slice(start), "orb-state");

  const mark = e.calls.length;
  await deliver(main, "panel-hidden");
  await waitFor("the stand-in gone", () => orbCalls(e).at(-1) === "hide" || undefined);
  watching = false;
  expect(mainWindowSteps(e.calls.slice(mark)).slice(0, 3)).toEqual(["bare true", "set_size", "set_position"]);
  const [back] = posesTo(e.calls.slice(mark), "orb-pose");
  const motionTime = (p: Pose | undefined): number => p?.values[1] ?? Number.NaN;
  expect(motionTime(back)).toBeGreaterThan(motionTime(there));
  expect(motionTime(back) - motionTime(there)).toBeLessThan((back!.at - there!.at) / 1_000 + 0.1);
  expect(whileMoving).toEqual([{ companion: false, palette: false }, { companion: false, palette: false }]);
}, T);

test("a question typed while the microphone listens: the orb thinks, then listens again", async () => {
  const { e, main } = await talking();
  const orb = e.context.pages().find((p) => p.url().endsWith("orb.html"))!.locator("#orb-host .presence");
  const shows = (state: string): Promise<unknown> => waitFor(`the orb ${state}`, async () => (await orb.getAttribute("data-state")) === state || undefined, 30_000);
  let answer = (): void => {};
  gate = new Promise((r) => { answer = r; });
  try {
    await openPalette(main);
    await shows("listening");
    await main.locator("#query-input").fill("typed question");
    await main.locator("#query-input").press("Enter");
    await shows("thinking");
  } finally {
    answer();
  }
  await shows("listening");
}, T);

test("a window that could not be resized still shows the palette", async () => {
  const { e, main } = await talking();
  e.handlers.set("plugin:window|set_size", (call) => {
    if (call.args["label"] === "main") throw new Error("no resize");
  });
  await openPalette(main);
  expect(await main.locator("#query-input").isVisible()).toBe(true);
}, T);

test("text typed in the palette stays there: a spoken answer comes as a card, and the next spoken phrase does not wipe it", async () => {
  const { e, main } = await talking();
  const input = main.locator("#query-input");
  let answer = (): void => {};
  gate = new Promise((r) => { answer = r; });
  try {
    const before = asked;
    await say(main);
    await waitFor("the phrase at the model", () => asked > before || undefined, 30_000);
    await openPalette(main);
    await waitFor("the palette in place", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === false || undefined);
    await input.fill("my draft");
  } finally {
    answer();
  }
  await waitFor("the answer on a card", () => e.calls.some((c) => c.args["event"] === "show-text") || undefined, 30_000);
  await settled(main);
  expect(await input.isVisible()).toBe(true);
  expect(await main.locator("#companion").isVisible()).toBe(false);
  expect(await input.inputValue()).toBe("my draft");
  await waitFor("listening again", async () => (await main.locator("#voice-state").getAttribute("data-state")) === "listening" || undefined, 30_000);
  const before = asked;
  await say(main);
  await waitFor("the second phrase at the model", () => asked > before || undefined, 30_000);
  await waitFor("the second phrase in the chat", async () => (await main.locator(".pl-chat .turn-user").count()) > 0 || undefined);
  expect(await input.inputValue()).toBe("my draft");
}, T);

test("voice stopped in the palette before the answer: the answer comes to the chat and the palette stays open", async () => {
  const { e, main } = await talking();
  let answer = (): void => {};
  gate = new Promise((r) => { answer = r; });
  try {
    const before = asked;
    await say(main);
    await waitFor("the phrase at the model", () => asked > before || undefined, 30_000);
    await openPalette(main);
    await waitFor("the palette in place", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === false || undefined);
    await main.locator("#query-input").press("Escape");
    await waitFor("voice off", async () => (await main.locator("#voice-state").getAttribute("data-state")) === "idle" || undefined);
  } finally {
    answer();
  }
  await main.locator(".pl-chat .turn-engine", { hasText: REPLY }).waitFor();
  await main.locator("#query-input").fill("next question");
  await main.locator("#query-input").press("Enter");
  await waitFor("the next typed turn begun, so the spoken one has ended", async () => (await main.locator(".pl-chat .turn-user", { hasText: "next question" }).count()) > 0 ? true : void (await main.locator("#query-input").press("Enter")));
  expect(e.callsOf("hide_panel")).toEqual([]);
}, T);

test("a spoken turn that already has a card keeps it: opening the palette before the answer does not swallow the answer", async () => {
  const { e, main } = await talking();
  const input = main.locator("#query-input");
  const idle = async (): Promise<true | undefined> => (await main.locator("#voice-state").getAttribute("data-state")) === "idle" || undefined;
  let first = (): void => {};
  let second = (): void => {};
  gate = new Promise((r) => { first = r; });
  try {
    await openPalette(main);
    await waitFor("the palette in place", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === false || undefined);
    const before = asked;
    await input.fill("typed question");
    await input.press("Enter");
    await waitFor("the typed question at the model", () => asked > before || undefined, 30_000);
    await say(main);
    await waitFor("the phrase heard", async () => (await main.locator("#voice-state").getAttribute("data-state")) === "thinking" || undefined, 30_000);
    await input.press("Escape");
    await waitFor("voice off", idle);
    await deliver(main, "panel-hidden");
    gate = new Promise((r) => { second = r; });
    first();
    await waitFor("the loader card of the spoken turn", () => e.calls.some((c) => c.args["event"] === "show-loader") || undefined, 30_000);
    await waitFor("the phrase at the model", () => asked > before + 1 || undefined, 30_000);
    const cards = e.calls.filter((c) => c.args["event"] === "show-text").length;
    await openPalette(main);
    second();
    await waitFor("the answer on its card", () => e.calls.filter((c) => c.args["event"] === "show-text").length > cards || undefined);
  } finally {
    first();
    second();
  }
}, T);

test("a phrase asked with the palette open, then a click outside: the orb answers, and the chat shows the answer without an error", async () => {
  const { e, main } = await talking();
  e.handlers.set("plugin:window|is_visible", () => true);
  await openPalette(main);
  await waitFor("the palette in place", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === false || undefined);
  await settled(main);
  let answer = (): void => {};
  gate = new Promise((r) => { answer = r; });
  try {
    const before = asked;
    await say(main);
    await waitFor("the phrase at the model", () => asked > before || undefined, 30_000);
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("blur")); });
    await main.locator("#companion").waitFor();
  } finally {
    answer();
  }
  await waitFor("the answer in the chat", async () => (await main.locator(".pl-chat .turn").allTextContents()).some((t) => t.includes(REPLY)) || undefined, 30_000);
  await waitFor("the turn over", async () => (await main.locator("#companion").getAttribute("data-state")) === "listening" || undefined, 30_000);
  await settled(main);
  expect(await main.locator(".pl-error").count()).toBe(0);
  expect(e.calls.filter((c) => c.args["event"] === "show-text")).toEqual([]);
}, T);

test("a click outside while the palette is still opening during a spoken turn closes it", async () => {
  const { e, main } = await talking();
  e.handlers.set("plugin:window|is_visible", () => true);
  const clickOutside = (): Promise<unknown> => main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("blur")); });
  await openPalette(main);
  await waitFor("the palette in place", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === false || undefined);
  await settled(main);
  await clickOutside();
  await main.locator("#companion").waitFor();
  await settled(main);
  let answer = (): void => {};
  gate = new Promise((r) => { answer = r; });
  try {
    const before = asked;
    await say(main);
    await waitFor("the phrase at the model", () => asked > before || undefined, 30_000);
    let opened = (): void => {};
    const opening = new Promise<void>((r) => { opened = r; });
    e.handlers.set("plugin:window|set_size", async () => { await opening; return null; });
    const mark = e.callsOf("plugin:window|set_size").length;
    await deliver(main, "panel-shown");
    await waitFor("the palette opening", () => e.callsOf("plugin:window|set_size").length > mark || undefined);
    await clickOutside();
    await settled(main);
    opened();
    await waitFor("the orb back", () => e.callsOf("set_pill_mode").at(-1)?.args["on"] === true || undefined);
    await main.locator("#companion").waitFor();
    await settled(main);
    expect(await main.locator("#query-input").isVisible()).toBe(false);
  } finally {
    answer();
  }
}, T);

test("a spoken turn answered in the pill leaves the memory question on screen", async () => {
  const { e, main } = await talking({ memoryQuestion: true });
  const card = e.context.pages().find((p) => p.url().endsWith("widget.html"))!;
  await card.getByText("What should Engine remember?").waitFor();
  const mark = e.calls.length;
  await say(main);
  const since = (): typeof e.calls => e.calls.slice(mark);
  await waitFor("the turn over", () => since().some((c) => c.args["event"] === "presence-event" && (c.args["payload"] as { type?: string }).type === "content-shown") || undefined, 30_000);
  await settled(main);
  expect(since().filter((c) => c.cmd === "plugin:window|hide" && c.args["label"] === "widget")).toEqual([]);
  expect(await card.locator(".onboarding-card").count()).toBe(1);
}, T);

test("the card of a finished task stays still through a voice talk, and leaves when it is closed", async () => {
  const taskId = "11111111-1111-4111-8111-000000000001";
  const item = { id: "22222222-2222-4222-8222-000000000001", seq: 1, createdAt: new Date().toISOString(), text: "Saved the table.", trigger: { kind: "task", label: "Background tasks" }, action: { kind: "open_task", taskId }, state: "card", canSay: false, why: "You gave Engine this task." };
  const { e, main, widget } = await talking();
  await e.context.route((u) => u.pathname === "/proactive", (route) => route.fulfill({ json: { epoch: "one", items: [item] } }));
  const card = widget.locator(".proactive-card");
  await card.waitFor({ timeout: 30_000 });
  await waitFor("main told the card is on screen", () => e.calls.some((c) => c.args["event"] === "proactive-shown") || undefined);
  const mark = e.calls.length;
  const window = (): string[] => e.calls.slice(mark).flatMap((c) => {
    if (c.args["label"] === "widget" && /\|(show|hide)$/.test(c.cmd)) return [c.cmd.split("|")[1]!];
    return c.args["event"] === "proactive-drop" ? ["drop"] : [];
  });
  for (const nth of [1, 2]) {
    const before = asked;
    await say(main);
    await waitFor(`phrase ${nth} at the model`, () => asked > before || undefined, 30_000);
    await waitFor(`answer ${nth} said`, async () => (await main.locator("#companion").getAttribute("data-state")) === "speaking" || undefined, 30_000);
    await waitFor("Engine listening again", async () => (await main.locator("#companion").getAttribute("data-state")) === "listening" || undefined, 30_000);
    await settled(main);
    expect([nth, window(), await card.count()]).toEqual([nth, [], 1]);
  }
  await card.getByRole("button", { name: /close|dismiss/i }).click();
  await waitFor("the window hidden", () => window().length > 0 || undefined);
  expect(window()).toEqual(["hide"]);
}, T);

test("a voice that did not load: one card in the conversation, the reason in Settings, and Try again brings the voice back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-fallback-"));
  const mended = join(dir, "mended");
  const worker = join(dir, "worker.py");
  writeFileSync(worker, `
import os, sys
sys.path.insert(0, ${JSON.stringify(dirname(FAKE_WORKER))})
import voice_worker as vw
real = vw.FakeModels.load
async def load(self, cfg, out):
    self.loaded.discard("pokka")
    if os.path.exists(${JSON.stringify(mended)}):
        return await real(self, cfg, out)
    out.event("warning", message="pokka failed to load (OSError); using macos-say for en", model="pokka", lang="en", fallback="macos-say", why="OSError", during="loading")
    return True
vw.FakeModels.load = load
sys.exit(vw.main())
`);
  gate = Promise.resolve();
  try {
    const { e, main, widget } = await talking({ worker: [worker] });
    await say(main);
    const card = widget.locator('.rule-note[data-kind="voice-fallback"]');
    await card.waitFor({ timeout: 30_000 });
    expect(await card.innerText()).toContain("I speak with the macOS system voice for now");
    await e.shot(widget, "voice-fallback-card");
    const settings = await e.open("settings", "settings.html");
    const slot = settings.locator('[data-fallback="en"]');
    await slot.getByText("The macOS system voice speaks instead").waitFor({ state: "attached" });
    await settings.getByRole("button", { name: "Voice and language", exact: true }).click();
    await slot.scrollIntoViewIfNeeded();
    await e.shot(settings, "voice-fallback-settings");
    await slot.getByRole("button", { name: "Try again" }).click();
    await slot.getByRole("button", { name: "Trying…" }).waitFor();
    await slot.getByRole("button", { name: "Try again" }).waitFor();
    expect(await card.count()).toBe(1);
    writeFileSync(mended, "");
    await card.getByRole("button", { name: "Try again" }).click();
    await card.getByText("speaks again.").waitFor();
    await settings.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    await slot.waitFor({ state: "hidden" });
    await card.waitFor({ state: "detached" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, T);
