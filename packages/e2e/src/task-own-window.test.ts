import { afterAll, afterEach, expect, test } from "bun:test";
import type { TaskRow } from "@agentic/contracts";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";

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

const idOf = (n: number): string => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const at = Date.now() - 6 * 60_000;
const row = (n: number, title: string, over: Partial<TaskRow>): TaskRow => ({ id: idOf(n), title, status: "working", reason: null, retryAt: null, doing: null, resultLine: null, cost: { usd: 0.05, unknownCalls: 0 }, card: null, createdAt: at, updatedAt: at, endedAt: null, ...over });
const CARD: TaskRow["card"] = { n: 6, hash: "hash-a", answers: ["deny", "always", "once"], ask: { kind: "file", path: "/Users/dana/Documents/Note apps comparison.md", exists: false, cloud: false, content: { text: "# Note apps", truncated: false } } };

interface Shown {
  tasks: TaskRow[];
  said?: string;
  sources?: string[];
}

async function daemon(shown: Shown) {
  const e = (engine = await Engine.start());
  const looks: string[] = [];
  const monitor = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: monitor, available_monitors: [monitor], outer_position: { x: 500, y: 100 }, current_monitor: monitor, scale_factor: 1 })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  await e.context.route((u) => u.pathname === "/tasks" || u.pathname.startsWith("/tasks/"), (route) => {
    const [, , id, verb] = new URL(route.request().url()).pathname.split("/");
    if (verb === "answer") shown.tasks = shown.tasks.map((t) => (t.id === id ? { ...t, status: "working", card: null } : t));
    const task = shown.tasks.find((t) => t.id === id);
    if (task === undefined) return route.fulfill({ json: { mode: "auto", tasks: shown.tasks } });
    if (verb !== undefined) return route.fulfill({ json: { task } });
    looks.push(task.id);
    return route.fulfill({ json: { task, result: null, sources: shown.sources ?? [], steps: [
      { n: 1, kind: "user", status: "done", tool: null, target: null, text: shown.said ?? "Plan a weekend trip to Lviv by train." },
      { n: 2, kind: "tool", status: "done", tool: "web_search", target: "trains", text: null },
      { n: 3, kind: "tool", status: "started", tool: "read_page", target: "train times", text: null },
    ] } });
  });
  return { e, looks };
}

test("each task has its own window: its thread, its card, its ×", async () => {
  const { e } = await daemon({ tasks: [row(1, "Plan the trip to Lviv", {}), row(2, "Compare three note apps", { status: "waiting", card: CARD })] });
  const trip = await e.open(`task-${idOf(1)}`, "task.html");
  const notes = await e.open(`task-${idOf(2)}`, "task.html");
  for (const p of [trip, notes]) await p.setViewportSize({ width: 384, height: 560 });
  await trip.getByRole("heading", { name: "Plan the trip to Lviv", level: 1 }).waitFor();
  await notes.getByRole("heading", { name: "Save a file to Documents?" }).waitFor();
  const calls = (cmd: string): string[] => e.calls.filter((c) => c.cmd === `plugin:window|${cmd}`).map((c) => c.from);
  await waitFor("both shown", () => calls("show").length === 2 || undefined);
  await e.shot(trip, "own-window");
  await e.shot(notes, "own-window-card");
  expect(await trip.getByText("Save a file to Documents?").count()).toBe(0);
  await trip.getByText("Hide steps").click();
  await trip.getByText("Reading train times · show steps").waitFor();
  const text = await trip.getByText("Plan a weekend trip").boundingBox();
  if (text === null) throw new Error("no text");
  await trip.mouse.move(text.x + 5, text.y + 5);
  await trip.mouse.down();
  await trip.mouse.move(text.x + 60, text.y + 40, { steps: 4 });
  await trip.mouse.up();
  const moves = (): number => e.calls.filter((c) => c.cmd === "plugin:window|set_position" && c.from === `task-${idOf(1)}`).length;
  expect(moves()).toBe(0);
  await trip.getByRole("button", { name: "Close" }).click();
  await waitFor("one closed", () => calls("close").length === 1 || undefined);
  expect(calls("close")).toEqual([`task-${idOf(1)}`]);
}, T);

test("a task that waits opens with the buttons of its card in view, however long the thread is", async () => {
  const { e } = await daemon({ tasks: [row(1, "Compare three note apps", { status: "waiting", card: CARD })], said: "Compare the note apps. ".repeat(80) });
  const page = await e.open(`task-${idOf(1)}`, "task.html");
  await page.setViewportSize({ width: 384, height: 900 });
  await waitFor("the window shown", () => e.callsOf("plugin:window|show").length > 0 || undefined);
  await e.shot(page, "own-window-long");
  const hidden = await page.getByRole("button", { name: "Allow once" }).evaluate((b) => {
    const box = b.closest(".tk-panel");
    return box === null ? undefined : { below: b.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom, scrolls: box.scrollHeight > box.clientHeight };
  });
  expect(hidden?.scrolls).toBe(true);
  expect(hidden?.below).toBeLessThanOrEqual(0);
}, T);

test("an answer in the small list takes the card out of the task's own window without waiting for its next look", async () => {
  const { e, looks } = await daemon({ tasks: [row(1, "Compare three note apps", { status: "waiting", card: CARD })] });
  const own = await e.open(`task-${idOf(1)}`, "task.html");
  const card = own.getByRole("heading", { name: "Save a file to Documents?" });
  await card.waitFor();
  await own.clock.install();
  await own.clock.pauseAt(Date.now() + 1000);
  const before = looks.length;
  await waitFor("the look that was already planned", () => looks.length > before || undefined);
  const list = await e.open("tasks", "tasks.html");
  await list.getByRole("heading", { name: "Save a file to Documents?" }).waitFor();
  await list.getByRole("status").filter({ hasText: "Save a file to Documents?" }).waitFor({ state: "attached" });
  await list.clock.runFor(600);
  await list.getByRole("button", { name: "Deny" }).click();
  await card.waitFor({ state: "hidden" });
}, T);

test("the menu of a task in the small list opens it in its own window", async () => {
  const { e } = await daemon({ tasks: [row(1, "Plan the trip to Lviv", { status: "waiting", card: CARD })] });
  const list = await e.open("tasks", "tasks.html");
  await list.getByRole("button", { name: "Tasks", exact: true }).click();
  await list.getByText("Plan the trip to Lviv").click({ button: "right" });
  const menu = await waitFor("the menu", () => e.callsOf("plugin:menu|new")[0]);
  const { items } = menu.args["options"] as { items: { text: string; handler: string }[] };
  expect(items.map((i) => i.text)).toStrictEqual(["Open in palette", "Open in a small window"]);
  const chosen = Number(items[1]!.handler.replace("__CHANNEL__:", ""));
  await list.evaluate((id) => {
    const shell = (globalThis as unknown as { __TAURI_INTERNALS__: { runCallback(id: number, message: unknown): void } }).__TAURI_INTERNALS__;
    shell.runCallback(id, { index: 0, message: "window" });
  }, chosen);
  const opened = await waitFor("the window asked for", () => e.callsOf("open_task_window")[0]);
  expect(opened.args).toStrictEqual({ task: idOf(1) });
}, T);

test("a source longer than the window shows its beginning, the name of the site", async () => {
  const long = `https://timetable.example/${"trains-to-lviv-".repeat(12)}`;
  const { e } = await daemon({ tasks: [row(1, "Plan the trip to Lviv", { status: "done", endedAt: at })], sources: [long] });
  const trip = await e.open(`task-${idOf(1)}`, "task.html");
  await trip.setViewportSize({ width: 384, height: 560 });
  const link = trip.getByRole("button", { name: /^timetable\.example/ });
  await link.waitFor();
  const seen = await link.evaluate((el) => {
    const page = globalThis as unknown as { document: { createRange(): { selectNodeContents(n: unknown): void; getBoundingClientRect(): { left: number; right: number } } } };
    const words = page.document.createRange();
    words.selectNodeContents(el);
    const box = (el as unknown as { getBoundingClientRect(): { left: number; right: number } }).getBoundingClientRect();
    const text = words.getBoundingClientRect();
    return { startCut: Math.max(0, Math.round(box.left - text.left)), tooLong: text.right > box.right };
  });
  expect(seen).toEqual({ startCut: 0, tooLong: true });
}, T);

test("Deny stays in one place from card to card, and no button that allows something comes under the pointer there", async () => {
  const folder: TaskRow["card"] = { n: 7, hash: "hash-b", answers: ["deny", "always", "task"], ask: { kind: "folder", path: "/Users/dana/Desktop", cloud: false } };
  const command: TaskRow["card"] = { n: 8, hash: "hash-c", answers: ["deny", "task", "once"], ask: { kind: "command", argv: ["ls"], folder: "/Users/dana/Desktop", cwd: "/Users/dana/Desktop", internet: false } };
  const internet: TaskRow["card"] = { n: 9, hash: "hash-d", answers: ["deny", "task"], ask: { kind: "internet", folder: "/Users/dana/Desktop", lasting: false } };
  const shown: Shown = { tasks: [] };
  const shownNow = (card: TaskRow["card"]): void => { shown.tasks = [row(1, "Compare three note apps", { status: "waiting", card })]; };
  const { e } = await daemon(shown);
  for (const [label, page, size] of [["tasks", "tasks.html", { width: 384, height: 700 }], [`task-${idOf(1)}`, "task.html", { width: 384, height: 560 }]] as const) {
    const places: { left: number; up: number; right: number; yes: number }[] = [];
    for (const card of [CARD, folder, command, internet]) {
      shownNow(card);
      const w = await e.open(label, page);
      await w.setViewportSize(size);
      const deny = w.getByRole("button", { name: "Deny" });
      await deny.waitFor();
      places.push(await deny.evaluate((b) => {
        const box = b.getBoundingClientRect();
        const end = (b.closest(".tk-answer") ?? b).getBoundingClientRect().bottom;
        const others = [...(b.closest(".tk-answer")?.querySelectorAll("button") ?? [])].filter((o) => o !== b).map((o) => o.getBoundingClientRect().left);
        return { left: box.left, up: end - box.bottom, right: box.right, yes: Math.min(...others) };
      }));
      await e.shot(w, `deny-${label}-${card!.n}`);
      await w.close();
    }
    expect(new Set(places.map((p) => `${p.left} ${p.up}`)).size).toBe(1);
    expect(Math.min(...places.map((p) => p.yes))).toBeGreaterThan(Math.max(...places.map((p) => p.right)));
  }
}, T);
