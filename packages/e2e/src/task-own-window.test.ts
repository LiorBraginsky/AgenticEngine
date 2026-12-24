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

test("each task has its own window: its thread, its card, its ×", async () => {
  const e = (engine = await Engine.start());
  const monitor = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
  for (const [cmd, answer] of Object.entries({ outer_position: { x: 500, y: 100 }, current_monitor: monitor, scale_factor: 1 })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  const tasks = [row(1, "Plan the trip to Lviv", {}), row(2, "Compare three note apps", { status: "waiting", card: CARD })];
  await e.context.route((u) => u.pathname === "/tasks" || u.pathname.startsWith("/tasks/"), (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[2];
    const task = tasks.find((t) => t.id === id);
    if (task === undefined) return route.fulfill({ json: { mode: "auto", tasks } });
    return route.fulfill({ json: { task, result: null, sources: [], steps: [
      { n: 1, kind: "user", status: "done", tool: null, target: null, text: "Plan a weekend trip to Lviv by train." },
      { n: 2, kind: "tool", status: "done", tool: "web_search", target: "trains", text: null },
      { n: 3, kind: "tool", status: "started", tool: "read_page", target: "train times", text: null },
    ] } });
  });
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
