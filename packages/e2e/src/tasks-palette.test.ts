import { afterAll, afterEach, expect, test } from "bun:test";
import type { TaskRow, TaskViewReply } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, type FrameTap, waitFor } from "./harness.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

const MONITOR = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
const ID = "11111111-1111-4111-8111-000000000001";
const OTHER = "11111111-1111-4111-8111-000000000002";
const FAILED = "11111111-1111-4111-8111-000000000003";
const at = Date.now() - 2 * 60_000;

const row = (id: string, title: string, over: Partial<TaskRow>): TaskRow => ({ id, title, status: "working", reason: null, retryAt: null, doing: null, resultLine: null, cost: { usd: 0.14, unknownCalls: 0 }, card: null, createdAt: at, updatedAt: at, endedAt: null, ...over });
const CARD: TaskRow["card"] = { n: 6, hash: "hash-a", answers: ["deny", "always", "once"], ask: { kind: "file", path: "/Users/dana/Documents/Note apps comparison.md", exists: false, cloud: false, content: { text: "# Note apps", truncated: false } } };

const STEPS: TaskViewReply["steps"] = [
  { n: 1, kind: "user", status: "done", tool: null, target: null, text: "Compare three note apps and save a short table to my Documents." },
  { n: 2, kind: "tool", status: "done", tool: "web_search", target: "note apps 2026", text: null },
  { n: 3, kind: "tool", status: "done", tool: "read_page", target: "bear.app/pricing", text: null },
  { n: 4, kind: "tool", status: "waiting", tool: "write_file", target: "Note apps comparison.md", text: null },
];

async function palettePage(prepare?: (e: Engine) => Promise<void>, onFrame?: FrameTap) {
  const e = (engine = await Engine.start(onFrame === undefined ? {} : { onFrame }));
  await prepare?.(e);
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: MONITOR, available_monitors: [MONITOR], current_monitor: MONITOR, scale_factor: 1, get_all_windows: ["main", "tasks"] })) {
    e.handlers.set(`plugin:window|${cmd}`, () => answer);
  }
  const state = { sent: [] as { path: string; body: unknown }[], links: [] as unknown[], done: false, rows: undefined as (() => TaskRow[]) | undefined, looks: 0, file: undefined as TaskViewReply["file"] };
  const tasks = (): TaskRow[] => state.rows?.() ?? [
    state.done ? row(ID, "Compare three note apps", { status: "done", endedAt: at }) : row(ID, "Compare three note apps", { status: "waiting", card: CARD }),
    row(OTHER, "Plan the trip to Lviv", { doing: { tool: "read_page", target: "train times" } }),
    row(FAILED, "Summarise my mail", { status: "failed", reason: "credit", endedAt: at }),
  ];
  const view = (id: string): TaskViewReply | undefined => {
    const task = tasks().find((t) => t.id === id);
    if (task === undefined) return undefined;
    const steps = id === ID ? (state.done ? STEPS.map((s) => ({ ...s, status: "done" as const })) : STEPS) : STEPS.slice(0, 2);
    return { task, ...(state.file === undefined ? {} : { file: state.file }), result: state.done && id === ID ? "Saved the table. Bear is the cheapest of the three." : null, steps, sources: state.done && id === ID ? ["https://bear.app/pricing", "https://obsidian.md/"] : [] };
  };
  await e.context.route((u) => u.pathname === "/tasks" || u.pathname.startsWith("/tasks/"), async (route) => {
    const path = new URL(route.request().url()).pathname;
    const [, , id, verb] = path.split("/");
    if (id === undefined) state.looks += 1;
    if (id === undefined) return route.fulfill({ json: { mode: "auto", tasks: tasks() } });
    if (verb !== undefined) {
      state.sent.push({ path: verb, body: route.request().postDataJSON() });
      if (verb === "answer") state.done = true;
      return route.fulfill({ json: { task: tasks().find((t) => t.id === id) } });
    }
    const reply = view(id);
    return reply === undefined ? route.fulfill({ status: 404, json: { error: "not_found" } }) : route.fulfill({ json: reply });
  });
  await e.context.route((u) => u.pathname.endsWith("/open-link"), (route) => {
    state.links.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const page = await e.open("main", "index.html");
  await page.setViewportSize({ width: 750, height: 480 });
  await page.getByPlaceholder("Ask Engine anything…").waitFor();
  return { e, page, state };
}

const deliver = (page: Page, event: string, payload: unknown): Promise<void> =>
  page.evaluate(([ev, p]) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(ev, p), [event, payload] as const);
const focusWindow = (page: Page): Promise<void> => page.evaluate("window.dispatchEvent(new Event('focus'))");

test("Tasks in the palette: the list, a thread with its card, an answer, the result and its sources", async () => {
  const { e, page, state } = await palettePage();
  await focusWindow(page);
  await page.getByRole("option", { name: /^Tasks/ }).click();
  await page.getByPlaceholder("Search tasks…").waitFor();
  await page.getByText("Plan the trip to Lviv").waitFor();
  const marked = (): Promise<unknown> => page.evaluate(`[...document.querySelectorAll(".tk-panel .tk-row")].filter((r) => getComputedStyle(r).backgroundColor !== "rgba(0, 0, 0, 0)").map((r) => r.querySelector(".tk-name").textContent)`);
  const told = (): Promise<unknown> => page.evaluate(`document.getElementById(document.activeElement.getAttribute("aria-activedescendant"))?.querySelector(".tk-name").textContent`);
  await page.getByText("Plan the trip to Lviv").hover();
  expect([await marked(), await told()]).toStrictEqual([["Plan the trip to Lviv"], "Plan the trip to Lviv"]);
  await page.keyboard.press("ArrowUp");
  expect([await marked(), await told()]).toStrictEqual([["Summarise my mail"], "Summarise my mail"]);
  await page.getByText("Compare three note apps").hover();
  await page.getByText("Plan the trip to Lviv").hover();
  await e.shot(page, "palette-tasks");
  await page.getByRole("button", { name: "Working · 1" }).click();
  await page.getByText("Plan the trip to Lviv").waitFor({ state: "hidden" });
  await e.shot(page, "palette-folded");
  expect(await told()).toBe("Compare three note apps");
  await page.keyboard.type("trip");
  await page.getByText("Working · 1").click();
  await page.keyboard.type(" to");
  expect(await page.getByPlaceholder("Search tasks…").inputValue()).toBe("trip to");
  await page.getByPlaceholder("Search tasks…").fill("");
  await page.getByRole("button", { name: "Working · 1" }).focus();
  await page.keyboard.press("Enter");
  await page.getByText("Plan the trip to Lviv").waitFor();
  await page.getByPlaceholder("Search tasks…").focus();
  await page.getByPlaceholder("Search tasks…").fill("note");
  await page.getByText("Plan the trip to Lviv").waitFor({ state: "hidden" });
  await page.keyboard.press("Enter");
  await page.getByPlaceholder("Add something to this task…").waitFor();
  await page.getByRole("heading", { name: "Save a file to Documents?" }).waitFor();
  await e.shot(page, "palette-thread");

  await page.keyboard.type("add the price");
  await page.keyboard.press("Enter");
  await waitFor("the message", () => state.sent.length === 1 || undefined);
  expect(state.sent).toEqual([{ path: "message", body: { text: "add the price" } }]);
  await waitFor("the field empty again", async () => (await page.getByPlaceholder("Add something to this task…").inputValue()) === "" || undefined);

  const from = await page.evaluate(() => performance.now());
  await waitFor("the card to accept presses", async () => (await page.evaluate(() => performance.now())) - from > 500 || undefined);
  await page.getByRole("button", { name: "Allow once" }).click();
  await page.keyboard.type("thanks");
  expect(await page.getByPlaceholder("Add something to this task…").inputValue()).toBe("thanks");
  await page.getByPlaceholder("Add something to this task…").fill("");
  await page.getByText("Bear is the cheapest").waitFor();
  expect(state.sent.at(-1)).toEqual({ path: "answer", body: { n: 6, hash: "hash-a", answer: "once" } });
  await page.getByRole("button", { name: "bear.app/pricing" }).click();
  await waitFor("the link", () => state.links.length === 1 || undefined);
  expect(state.links).toEqual([{ url: "https://bear.app/pricing" }]);
  await e.shot(page, "palette-result");
  await page.getByText("Hide steps").click();
  await page.getByText("show steps").waitFor();

  await page.keyboard.press("Escape");
  await page.getByPlaceholder("Search tasks…").waitFor();
  await page.keyboard.press("Escape");
  await page.getByPlaceholder("Ask Engine anything…").waitFor();
}, T);

test("a task pressed in the small window opens in the palette; one that failed offers to continue", async () => {
  const { e, page, state } = await palettePage();
  await deliver(page, "tasks-open", { taskId: FAILED });
  await page.getByText("Your account needs credit.").waitFor();
  await waitFor("the palette shown", () => e.callsOf("open_window").some((c) => c.args.label === "main") || undefined);
  await e.shot(page, "palette-failed");
  await page.getByRole("button", { name: "Continue" }).click();
  await waitFor("continue", () => state.sent.length === 1 || undefined);
  expect(state.sent).toEqual([{ path: "continue", body: {} }]);
}, T);

test("while the engine keeps tasks off the palette has no trace of them", async () => {
  const e = (engine = await Engine.start());
  await e.context.route((u) => u.pathname === "/tasks", (route) => route.fulfill({ status: 404, json: { error: "not_found" } }));
  const page = await e.open("main", "index.html");
  await page.getByPlaceholder("Ask Engine anything…").waitFor();
  const asked = page.waitForResponse((r) => new URL(r.url()).pathname === "/tasks");
  await focusWindow(page);
  expect((await asked).status()).toBe(404);
  expect(await page.getByRole("option", { name: /^Tasks/ }).count()).toBe(0);
}, T);

const scrollOf = (page: Page): Promise<number> => page.locator(".tk-panel").evaluate((p) => p.scrollTop);

test("a long card opens at its beginning and says there is more", async () => {
  const { e, page, state } = await palettePage();
  const long: TaskRow["card"] = { n: 6, hash: "h", answers: ["deny", "once"], ask: { kind: "command", argv: ["bash", "-lc", `first ${"echo step && ".repeat(300)}last`], folder: "/Users/dana/demo", cwd: "/Users/dana/demo", internet: true } };
  state.rows = () => [row(ID, "Build it", { status: "waiting", card: long })];
  await deliver(page, "tasks-open", { taskId: ID });
  await page.getByText("Scroll to see all of it.").waitFor();
  await e.shot(page, "palette-long-card");
  expect(await page.evaluate(`getComputedStyle(document.querySelector(".tk-panel-more")).backgroundColor`)).toBe("rgba(0, 0, 0, 0)");
  const inside = await page.getByRole("heading", { name: "Run a command in demo?" }).evaluate((n) => n.getBoundingClientRect().top >= (n.closest(".tk-panel")?.getBoundingClientRect().top ?? Infinity) - 1);
  expect(inside).toBe(true);
  await page.locator(".tk-panel").evaluate((p) => { p.scrollTop = p.scrollHeight; });
  await page.getByText("Scroll to see all of it.").waitFor({ state: "hidden" });
}, T);

test("after a press on a task the keyboard writes to it, and Escape goes back", async () => {
  const { page } = await palettePage();
  await focusWindow(page);
  await page.getByRole("option", { name: /^Tasks/ }).click();
  await page.getByText("Plan the trip to Lviv").click();
  const field = page.getByPlaceholder("Add something to this task…");
  await field.waitFor();
  await page.keyboard.type("hello");
  expect(await field.inputValue()).toBe("hello");
  await page.getByRole("button", { name: "Stop" }).focus();
  await page.keyboard.press("Escape");
  await page.getByPlaceholder("Search tasks…").waitFor();
}, T);

test("a look at the daemon moves neither the scroll nor the selected text", async () => {
  const { page, state } = await palettePage();
  let cost = 0;
  state.rows = () => Array.from({ length: 20 }, (_, i) => row(`11111111-1111-4111-8111-0000000001${String(i).padStart(2, "0")}`, `Task ${i}`, { cost: { usd: ++cost, unknownCalls: 0 } }));
  await deliver(page, "tasks-open", {});
  await page.getByText("Task 19").waitFor();
  await page.locator(".tk-panel").evaluate((p) => { p.scrollTop = 400; });
  const from = await scrollOf(page);
  const twoLooks = async (): Promise<void> => {
    const seen = state.looks;
    await waitFor("two more looks", () => state.looks >= seen + 2 || undefined);
  };
  await twoLooks();
  expect(await scrollOf(page)).toBe(from);
  await page.getByText("Task 19").click();
  await page.locator(".tk-you").selectText();
  const selected = await page.evaluate("String(getSelection())");
  expect(selected).not.toBe("");
  await twoLooks();
  expect(await page.evaluate("String(getSelection())")).toBe(selected);
}, T);

test("a press that moves the mark still opens its task, and folding or a finished task does not move the list", async () => {
  const { page, state } = await palettePage();
  let done = false;
  const many = (from: number, count: number, over: Partial<TaskRow>): TaskRow[] => Array.from({ length: count }, (_, i) => row(`11111111-1111-4111-8111-0000000002${String(from + i).padStart(2, "0")}`, `Task ${from + i}`, over));
  state.rows = () => [...many(0, 12, { status: "failed", reason: "credit" }), ...many(12, 1, done ? { status: "done" } : {}), ...many(13, 11, {}), ...many(24, 12, { status: "done" })];
  await deliver(page, "tasks-open", {});
  await page.getByText("Task 35").waitFor();
  const last = page.getByRole("button", { name: "Done · 12" });
  await last.click();
  await page.locator(".tk-panel").evaluate((p) => { p.scrollTop = p.scrollHeight; });
  const target = await page.getByRole("option", { name: /Task 12/ }).boundingBox();
  if (target === null) throw new Error("no row");
  await page.mouse.move(target.x + 60, target.y + 10);
  const from = await scrollOf(page);
  expect(from).toBeGreaterThan(300);
  done = true;
  await page.getByRole("button", { name: "Done · 13" }).waitFor();
  expect(await scrollOf(page)).toBeGreaterThan(from - 100);

  await page.getByText("Task 20").hover();
  const working = page.getByRole("button", { name: "Working · 11" });
  await working.evaluate((n) => { n.scrollIntoView({ block: "center" }); });
  await working.click();
  await waitFor("folded", async () => (await page.getByText("Task 20").count()) === 0 || undefined);
  const box = await working.boundingBox();
  expect(box !== null && box.y > 56 && box.y < 440).toBe(true);
  await working.click();

  await page.getByText("Task 20").hover();
  const at = await page.getByText("Task 20").boundingBox();
  if (at === null) throw new Error("no row");
  await page.mouse.move(at.x + 5, at.y + 5);
  await page.keyboard.press("ArrowUp");
  await page.mouse.down();
  await page.mouse.move(at.x + 6, at.y + 5);
  await page.mouse.up();
  await page.getByPlaceholder("Add something to this task…").waitFor();
}, T);

const RESULT = "Bear came out cheaper of the three. The table is saved in Documents.";

async function conversationPage(older = 0) {
  const opened = await palettePage((e) => e.context.clock.install());
  const { e, page } = opened;
  e.handlers.set("plugin:window|get_all_windows", () => ["main", "tasks", "widget"]);
  const outbox = { epoch: "e1", items: [] as unknown[] };
  const said = [...Array.from({ length: older }, (_, i) => ({ id: `o${i}`, role: "assistant", content: `Older reply ${i}`, created_at: at - 120_000 + i })), { id: "m1", role: "user", content: "Compare three note apps", created_at: at - 60_000 }];
  await e.context.route((u) => u.pathname === "/memory/conversation", (route) => route.fulfill({ json: { messages: said.toReversed(), next_before: null } }));
  await e.context.route((u) => u.pathname === "/proactive", (route) => route.fulfill({ json: outbox }));
  const cards = (): string[] => e.calls.filter((c) => c.args.event === "show-proactive").map((c) => (c.args.payload as { item: { text: string } }).item.text);
  const remind = (createdAt: string): void => { outbox.items = [...outbox.items, { id: "22222222-2222-4222-8222-000000000002", seq: 2, createdAt, text: "Call the bank", trigger: { kind: "reminder", label: "Bank" }, state: "card", canSay: false, why: "w" }]; };
  const finish = async (): Promise<void> => {
    const createdAt = await page.evaluate(() => new Date().toISOString());
    opened.state.done = true;
    opened.state.file = { name: "Note apps comparison.md", opens: true };
    said.push({ id: "m2", role: "assistant", content: RESULT, created_at: at + 1 });
    opened.state.rows = () => [row(ID, "Compare three note apps", { status: "done", endedAt: at, resultLine: "Bear is the cheapest of the three." })];
    outbox.items = [{ id: "22222222-2222-4222-8222-000000000001", seq: 1, createdAt, text: RESULT, trigger: { kind: "task", label: "Background tasks" }, action: { kind: "open_task", taskId: ID }, state: "card", canSay: false, why: "w" }];
    await page.clock.fastForward(10_000);
  };
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/memory/conversation");
  await focusWindow(page);
  await loaded;
  await deliver(page, "tasks-open", {});
  await waitFor("the palette shown", () => e.callsOf("open_window").some((c) => c.args.label === "main") || undefined);
  await page.keyboard.press("Escape");
  await page.getByText("Open Conversation").first().click();
  const chat = page.locator(".pl-chat");
  await chat.getByText("Needs your answer: Save a file to Documents?").waitFor();
  return { ...opened, chat, cards, finish, remind, outbox };
}

test("the open conversation tells the result; read there, it brings no card, and a press opens the task", async () => {
  const { e, page, chat, cards, finish, remind, state } = await conversationPage();
  await finish();
  await chat.getByText(RESULT).waitFor();
  expect(await chat.getByText("Needs your answer").count()).toBe(0);
  const row = chat.locator(".feed-task");
  expect(await row.locator(".feed-task-line").textContent()).toBe("Ready");
  await e.shot(page, "conversation-task-result");
  await row.getByRole("button", { name: "Open file" }).click();
  await waitFor("the file asked for", () => state.sent.some((s) => s.path === "open-file") || undefined);
  await deliver(page, "panel-hidden", null);
  remind(await page.evaluate(() => new Date().toISOString()));
  await page.clock.fastForward(10_000);
  await waitFor("a card", () => cards().length > 0 || undefined);
  expect(cards()).toEqual(["Call the bank"]);

  await chat.getByRole("button", { name: "Open task" }).click();
  await page.getByPlaceholder("Add something to this task…").waitFor();
  await page.getByText("Saved the table.").waitFor();
}, T);

test("a question read in the conversation does not count as the result that came just before the palette closed", async () => {
  const { page, cards, state, outbox } = await conversationPage();
  const createdAt = await page.evaluate(() => new Date().toISOString());
  state.rows = () => [row(ID, "Compare three note apps", { status: "done", endedAt: at, resultLine: "Bear is the cheapest of the three." })];
  outbox.items = [{ id: "22222222-2222-4222-8222-000000000001", seq: 1, createdAt, text: RESULT, trigger: { kind: "task", label: "Background tasks" }, action: { kind: "open_task", taskId: ID }, state: "card", canSay: false, why: "w" }];
  await deliver(page, "panel-hidden", null);
  await page.clock.fastForward(10_000);
  await waitFor("the card", () => cards()[0] === RESULT || undefined);
}, T);

test("a result that came below what was on screen still brings its card once the palette is closed", async () => {
  const { page, chat, cards, finish } = await conversationPage(40);
  await chat.evaluate((c) => { c.scrollTop = 200; });
  await finish();
  await chat.getByText(RESULT).waitFor({ state: "attached" });
  await deliver(page, "panel-hidden", null);
  await page.clock.fastForward(10_000);
  await waitFor("the card", () => cards()[0] === RESULT || undefined);
}, T);

test("a task at work has a live row where it was started, in one place at a time", async () => {
  const { e, page, state, chat } = await conversationPage();
  state.rows = () => [row(ID, "Compare three note apps", { doing: { tool: "read_page", target: "reviews" } })];
  await deliver(page, "tasks-changed", null);
  await chat.locator('.feed-task[data-status="working"]').getByText("Reading reviews").waitFor();
  await e.shot(page, "conversation-task-working");
  state.rows = () => [row(ID, "Compare three note apps", { doing: { tool: "read_page", target: "prices" } })];
  await page.clock.fastForward(3_000);
  await chat.getByText("Reading prices").waitFor();
  expect(await chat.locator(".feed-task").count()).toBe(1);
}, T);

test("the card about a task opens its thread in the palette", async () => {
  const { e, page } = await palettePage();
  await deliver(page, "proactive-action", { req: 1, action: { kind: "open_task", taskId: ID } });
  await page.getByRole("heading", { name: "Save a file to Documents?" }).waitFor();
  await waitFor("the answer to the card", () => e.calls.some((c) => c.args.event === "proactive-action-done" && (c.args.payload as { ok?: unknown }).ok === true) || undefined);
  expect(e.callsOf("open_window").some((c) => c.args.label === "main")).toBe(true);
}, T);

test("Tell me with voice off opens the palette and asks there, in Engine's words and not the person's", async () => {
  const sent: string[] = [];
  const { e, page } = await palettePage(undefined, ({ dir, data }) => { if (dir === "up") sent.push(String(data)); });
  await deliver(page, "proactive-action", { req: 1, action: { kind: "tell_task", title: "Compare three note apps" } });
  await waitFor("the answer to the card", () => e.calls.some((c) => c.args.event === "proactive-action-done" && (c.args.payload as { ok?: unknown }).ok === true) || undefined);
  expect(e.callsOf("open_window").some((c) => c.args.label === "main")).toBe(true);
  const start = await waitFor("the question sent", () => sent.find((t) => t.includes("session_start")));
  expect(JSON.parse(start)).toMatchObject({ trigger: "external" });
  expect(start).toContain("“Compare three note apps”?");
}, T);

test("a waiting task's news brings no second card: the Tasks window asks the question", async () => {
  const { page, cards, remind, outbox } = await conversationPage();
  await deliver(page, "panel-hidden", null);
  const createdAt = await page.evaluate(() => new Date(Date.now() + 60_000).toISOString());
  outbox.items = [{ id: "22222222-2222-4222-8222-000000000001", seq: 1, createdAt, text: "“Compare three note apps” needs your answer", trigger: { kind: "task", label: "Background tasks" }, action: { kind: "open_task", taskId: ID, asks: true }, state: "card", canSay: false, why: "w" }];
  remind(createdAt);
  await page.clock.fastForward(10_000);
  await waitFor("a card", () => cards().length > 0 || undefined);
  expect(cards()).toEqual(["Call the bank"]);
}, T);

test("a waiting task's news keeps its card when Engine is about to say it aloud: speech needs a visible cue", async () => {
  const { page, cards, remind, outbox } = await conversationPage();
  await deliver(page, "panel-hidden", null);
  const createdAt = await page.evaluate(() => new Date(Date.now() + 60_000).toISOString());
  outbox.items = [{ id: "22222222-2222-4222-8222-000000000001", seq: 1, createdAt, text: "“Compare three note apps” needs your answer", trigger: { kind: "task", label: "Background tasks" }, action: { kind: "open_task", taskId: ID, asks: true }, state: "waiting_cue", canSay: false, why: "w" }];
  remind(createdAt);
  await page.clock.fastForward(10_000);
  await waitFor("a card", () => cards().length > 0 || undefined);
  expect(cards()).toEqual(["“Compare three note apps” needs your answer"]);
}, T);

test("the card about a finished task has Engine's own words, with the rare actions behind ⋯", async () => {
  const { e, state } = await palettePage();
  state.file = { name: "Note apps comparison.md", opens: true };
  state.rows = () => [row(ID, "Compare three note apps", { status: "done", endedAt: at, resultLine: "Bear is the cheapest of the three." })];
  const widget = await e.open("widget", "widget.html");
  await widget.setViewportSize({ width: 384, height: 260 });
  await deliver(widget, "show-proactive", { token: 1, item: { id: "22222222-2222-4222-8222-000000000001", seq: 1, createdAt: new Date().toISOString(), text: RESULT, trigger: { kind: "task", label: "Background tasks" }, action: { kind: "open_task", taskId: ID }, state: "card", canSay: false, why: "Speak first is off." } });
  await widget.getByText(RESULT).waitFor();
  await widget.getByRole("button", { name: "Open file" }).waitFor();
  await e.shot(widget, "task-card-ready");
  expect(await widget.getByText("Don't speak today").isVisible()).toBe(false);
  await widget.getByRole("button", { name: "More" }).click();
  await widget.getByText("Don't speak today").waitFor();
  const [card, last] = await Promise.all([widget.locator(".proactive-card").boundingBox(), widget.getByText("Never speak for tasks").boundingBox()]);
  expect(last!.x + last!.width).toBeLessThanOrEqual(card!.x + card!.width);
  await e.shot(widget, "task-card-more");
  await widget.getByRole("button", { name: "Open file" }).click();
  await waitFor("the file asked for", () => state.sent.length > 0 || undefined);
  expect(state.sent).toEqual([{ path: "open-file", body: {} }]);
}, T);

test("each task shows the AI that does it, and a running one can go on with another from its own page", async () => {
  const mine = [{ ref: "anthropic:claude-sonnet-5-5", name: "Claude Sonnet 5.5" }, { ref: "google:gemini-3.8-flash", name: "Gemini 3.8 Flash" }, { ref: "xai:grok-4.7", name: "Grok 4.7" }, { ref: "openai:gpt-6.2-sol", name: "GPT-6.2 Sol" }];
  const { e, page, state } = await palettePage(async (engine) => void await engine.context.route((u) => u.pathname === "/settings", async (route) => {
    const res = await route.fetch({ url: `http://127.0.0.1:${engine.port}/settings` });
    const view = (await res.json()) as { settings: { models: object }; status: { keys: { provider: string }[] } };
    const keys = view.status.keys.map((k) => ({ ...k, state: k.provider === "openai" ? "missing" : "present" }));
    await route.fulfill({ response: res, json: { ...view, settings: { ...view.settings, agent: "llm", models: { ...view.settings.models, brain: mine[0]!.ref }, myModels: mine }, status: { ...view.status, keys } } });
  }));
  const ai = (n: number, service: string): NonNullable<TaskRow["model"]> => ({ ...mine[n]!, service, local: false });
  const [gemini, grok] = [ai(1, "Gemini"), ai(2, "Grok")];
  state.rows = () => [
    row(ID, "Compare three note apps", { status: "waiting", card: CARD, model: ai(0, "Claude") }),
    row(OTHER, "Plan the trip to Lviv", { doing: { tool: "read_page", target: "train times" }, model: state.sent.length === 0 ? grok : gemini }),
    row(FAILED, "Summarise my mail", { status: "failed", reason: "credit", endedAt: at, model: ai(3, "ChatGPT") }),
    row("11111111-1111-4111-8111-000000000004", "Sort the photos folder", { status: "done", endedAt: at, model: { ref: "openai-compat:gemma@ollama", name: "Gemma 4 E4B", service: null, local: true } }),
  ];
  await focusWindow(page);
  await page.getByRole("option", { name: /^Tasks/ }).click();
  await page.getByText("Grok 4.7 · Reading train times").waitFor();
  await page.getByText("Didn't finish: your ChatGPT account needs credit").waitFor();
  await waitFor("the logos", async () => (await page.locator(".tk-ai-mark path[fill=currentColor]").count()) === 3 || undefined);
  await e.shot(page, "palette-tasks-ai");

  await page.getByText("Plan the trip to Lviv").click();
  const menu = page.getByRole("combobox", { name: "Model: Grok 4.7" });
  await menu.click();
  await page.getByText("The new model gets everything this task has read so far.").waitFor();
  await e.shot(page, "palette-task-ai-menu");
  await page.keyboard.press("Escape");
  await page.getByPlaceholder("Add something to this task…").waitFor();
  await menu.click();
  await page.getByRole("option", { name: /Gemini 3\.8 Flash/ }).click();
  await page.getByRole("combobox", { name: "Model: Gemini 3.8 Flash" }).waitFor();
  expect(state.sent).toEqual([{ path: "continue", body: { model: "google:gemini-3.8-flash" } }]);
  await e.shot(page, "palette-task-ai");
}, T);

test("in the palette a person makes one task think harder: only this is sent, and the task shows it", async () => {
  const { e, page, state } = await palettePage();
  const model = { ref: "aa:one", name: "Claude Opus 5.6", service: "Claude", local: false };
  let thinking: TaskRow["thinking"] = "quick";
  state.rows = () => [row(OTHER, "Plan the trip to Lviv", { model, thinking })];
  await focusWindow(page);
  await page.getByRole("option", { name: /^Tasks/ }).click();
  await page.getByText("Plan the trip to Lviv").click();
  const chip = page.getByRole("combobox", { name: /^How hard it thinks/ });
  await chip.click();
  await page.getByText("Only for this task. Starts with its next step.").waitFor();
  await e.shot(page, "palette-strength");
  thinking = "careful";
  await page.getByRole("option", { name: /^Careful/ }).click();
  await waitFor("the level to be sent", () => state.sent.length === 1 || undefined);
  expect(state.sent).toEqual([{ path: "thinking", body: { thinking: "careful" } }]);
  await page.getByRole("combobox", { name: "How hard it thinks: Careful" }).waitFor();
  thinking = "always_same";
  await page.getByText("Always thinks the same").waitFor();
  expect(await chip.count()).toBe(0);
  await e.shot(page, "palette-strength-same");
}, T);
