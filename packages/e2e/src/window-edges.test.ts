import { afterAll, afterEach, expect, test } from "bun:test";
import type { TaskRow } from "@agentic/contracts";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, getBrowser, waitFor } from "./harness.js";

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

const TASK_ID = "11111111-1111-4111-8111-000000000001";
const NOW = Date.now();
const TASK: TaskRow = {
  id: TASK_ID, title: "Compare three note apps", status: "waiting", reason: null, retryAt: null, doing: null, resultLine: null,
  cost: { usd: 0.05, unknownCalls: 0 }, createdAt: NOW, updatedAt: NOW, endedAt: null,
  card: { n: 4, hash: "hash-a", answers: ["deny", "always", "once"], ask: { kind: "file", path: "/Users/dana/Documents/Notes.md", exists: false, cloud: false, content: { text: "# Notes", truncated: false } } },
};

interface Bitmap { width: number; height: number }
interface Drawing {
  createImageBitmap(png: Blob): Promise<Bitmap>;
  OffscreenCanvas: new (width: number, height: number) => {
    getContext(kind: "2d"): { drawImage(from: Bitmap, x: number, y: number): void; getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray } };
  };
}

async function paintedAtTheEdge(page: Page, host: string, card: string): Promise<{ edge: number; card: number }> {
  await page.locator(card).first().waitFor();
  const box = await page.locator(host).boundingBox();
  const inner = await page.locator(card).first().boundingBox();
  if (box === null || inner === null) throw new Error(`${host} or ${card} has no box`);
  const size = { width: Math.ceil(box.width), height: Math.ceil(box.height) };
  await page.setViewportSize(size);
  const png = (await page.screenshot({ omitBackground: true, animations: "disabled" })).toString("base64");
  const reader = await (await getBrowser()).newPage();
  try {
    return await reader.evaluate(async ({ png, x, y }) => {
      const { createImageBitmap: decode, OffscreenCanvas: Canvas } = globalThis as unknown as Drawing;
      const bitmap = await decode(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const { width, height } = bitmap;
      const ctx = new Canvas(width, height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, width, height);
      const alpha = (px: number, py: number): number => data[(py * width + px) * 4 + 3]!;
      let edge = 0;
      for (let i = 0; i < width; i += 1) edge = Math.max(edge, alpha(i, 0), alpha(i, height - 1));
      for (let i = 0; i < height; i += 1) edge = Math.max(edge, alpha(0, i), alpha(width - 1, i));
      return { edge, card: alpha(x, y) };
    }, { png, x: Math.round(inner.x + inner.width / 2), y: Math.round(inner.y + 6) });
  } finally {
    await reader.close();
  }
}

const SCHEMES = ["light", "dark"] as const;

test("no card paints up to the edge of its transparent window, where a shadow would be cut off", async () => {
  const e = (engine = await Engine.start({ llmProvider: null }));
  const monitor = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: monitor, available_monitors: [monitor], outer_position: { x: 500, y: 100 }, current_monitor: monitor, scale_factor: 1 })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  await e.context.route((u) => u.pathname === "/tasks" || u.pathname.startsWith("/tasks/"), (route) =>
    route.fulfill({ json: new URL(route.request().url()).pathname === "/tasks" ? { mode: "auto", tasks: [TASK] } : { task: TASK, result: null, sources: [], steps: [] } }));
  const windows = [
    { page: await e.open("tasks", "tasks.html"), width: 384, host: "#tasks-host", card: ".tk-card" },
    { page: await e.open(`task-${TASK_ID}`, "task.html"), width: 384, host: "#task-host", card: ".tk-card" },
  ];
  for (const { page, width, host, card } of windows) {
    await page.setViewportSize({ width, height: 640 });
    for (const colorScheme of SCHEMES) {
      await page.emulateMedia({ colorScheme });
      const painted = await paintedAtTheEdge(page, host, card);
      expect({ card, colorScheme, edge: painted.edge }).toEqual({ card, colorScheme, edge: 0 });
      expect(painted.card).toBeGreaterThan(0);
    }
  }
}, T);

test("the first run is glass that macOS blurs, like the palette: put on before it shows, filled to the edge at every step, taken off for the cards", async () => {
  const e = (engine = await Engine.start({ llmProvider: null }));
  const widget = await e.open("widget", "widget.html");
  const card = widget.locator(".onboarding-card");
  const own = (cmd: string): number[] => e.calls.flatMap((c, i) => (c.from === "widget" && c.cmd === cmd ? [i] : []));
  const bare = (): unknown[] => e.callsOf("set_window_bare").filter((c) => c.from === "widget").map((c) => c.args["bare"]);
  const lastSize = (): { width: number; height: number } => {
    const [, width, height] = /"width":([\d.]+),"height":([\d.]+)/.exec(JSON.stringify(e.calls[own("plugin:window|set_size").at(-1) ?? -1]?.args)) ?? [];
    return { width: Number(width), height: Number(height) };
  };
  const [shown] = await waitFor("the first run on screen", () => (own("plugin:window|show").length > 0 ? own("plugin:window|show") : undefined));
  expect(bare()).toEqual([false]);
  expect(own("set_window_bare")[0]!).toBeLessThan(shown!);

  await widget.setViewportSize({ width: lastSize().width, height: 900 });
  for (let step = 0; step < 4; step += 1) {
    await widget.locator(`.onboarding-card[data-step="${step}"]`).waitFor();
    const box = await waitFor(`the window to fit step ${step}`, async () => {
      const at = await card.boundingBox();
      return at !== null && Math.abs(lastSize().height - at.height) <= 1 ? at : undefined;
    });
    expect({ x: box.x, y: box.y, width: box.width }).toEqual({ x: 0, y: 0, width: lastSize().width });
    expect(await widget.evaluate("getComputedStyle(document.querySelector('.onboarding-card')).backdropFilter")).toBe("none");
    await widget.locator(".ob-next").click();
  }

  await widget.locator(".ob-skip").click();
  await waitFor("the glass taken off", () => bare().length === 2 || undefined);
  expect(bare()).toEqual([false, true]);
  expect(own("set_window_bare")[1]!).toBeGreaterThan(own("plugin:window|hide").at(-1)!);
  expect(await widget.locator("#widget-host").getAttribute("data-glass")).toBeNull();
}, T);

const LATE = [
  { event: "show-status", payload: { variant: "error", message: "No answer" }, card: ".status-card" },
  { event: "rule-notes", payload: { notices: [{ id: crypto.randomUUID(), kind: "saved", text: "Always include prices." }] }, card: ".rule-note" },
];
test.each(LATE)("$event: a card that comes while the first run is still hiding is measured again once the glass is off", async ({ event, payload, card }) => {
  const e = (engine = await Engine.start({ llmProvider: null }));
  const main = await e.open("main", "index.html");
  const widget = await e.open("widget", "widget.html");
  let hidden = (): void => {};
  let hiding = false;
  e.handlers.set("plugin:window|hide", () => {
    hiding = true;
    return new Promise<null>((resolve) => { hidden = () => resolve(null); });
  });
  await widget.locator(".ob-skip").click();
  await waitFor("the first run hiding", () => hiding || undefined);
  await widget.setViewportSize({ width: 360, height: 640 });
  await main.evaluate(({ event, payload }) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: object): Promise<void> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "widget" }, event, payload }), { event, payload });
  await widget.locator(card).waitFor();
  hidden();
  await waitFor("the window around the whole card", async () => {
    const host = await widget.locator("#widget-host[data-glass]").count() === 0 ? await widget.locator("#widget-host").boundingBox() : null;
    const sizes = e.calls.filter((c) => c.from === "widget" && c.cmd === "plugin:window|set_size");
    const height = Number(/"height":([\d.]+)/.exec(JSON.stringify(sizes.at(-1)?.args))?.[1]);
    return (host !== null && height >= host.height) || undefined;
  });
}, T);

test("an answer card and a rule card under it leave the window's edge clear", async () => {
  const e = (engine = await Engine.start());
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const widget = await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  await main.locator("#query-input").fill("hello engine");
  await main.locator("#query-input").press("Enter");
  await widget.locator(".color-picker-widget").first().waitFor();
  const notices = [{ id: crypto.randomUUID(), kind: "saved", text: "Always include prices." }];
  await main.evaluate((payload) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: object): Promise<void> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "widget" }, event: "rule-notes", payload }), { notices });
  await widget.setViewportSize({ width: 360, height: 640 });
  await widget.locator(".rule-note").waitFor();
  for (const colorScheme of SCHEMES) {
    await widget.emulateMedia({ colorScheme });
    for (const card of [".color-picker-widget", ".rule-note"]) {
      const painted = await paintedAtTheEdge(widget, "#widget-host", card);
      expect({ card, colorScheme, edge: painted.edge }).toEqual({ card, colorScheme, edge: 0 });
      expect(painted.card).toBeGreaterThan(0);
    }
  }
}, T);
