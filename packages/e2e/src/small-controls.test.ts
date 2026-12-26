import { afterAll, afterEach, expect, test } from "bun:test";
import type { Locator, Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine } from "./harness.js";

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

interface Look { fill: string; layer: string; line: string }
const lookOf = (at: Locator): Promise<Look> => at.evaluate((el) => {
  const css = (globalThis as unknown as { getComputedStyle(e: unknown): Record<string, string> }).getComputedStyle(el);
  return { fill: css["backgroundColor"]!, layer: css["backgroundImage"]!, line: css["textDecorationLine"]! };
});

async function answers(s: Page, at: Locator): Promise<{ fill: "kept" | "changed"; layer: string; line: string }> {
  await s.mouse.move(1, 1);
  const rest = await lookOf(at);
  expect(rest).toMatchObject({ layer: "none", line: "none" });
  await at.hover();
  const { fill, layer, line } = await lookOf(at);
  return { fill: fill === rest.fill ? "kept" : "changed", layer: layer === "none" ? layer : "tone", line };
}
const BOX = { fill: "kept", layer: "tone", line: "none" } as const;
const WORDS = { fill: "kept", layer: "none", line: "underline" } as const;

async function openFacts(e: Engine): Promise<Page> {
  const facts = ["Prefers tea", "Lives in Kyiv"].map((fact, i) => ({ id: `f${i + 1}`, fact, provenance: "chat", scope: "user", expiry: null, confidence: 1, authored_by: "agent" }));
  await e.context.route((u) => u.pathname === "/memory/facts", (route) => route.fulfill({ json: { facts } }));
  const s = await e.open("memory", "memory.html");
  await s.setViewportSize({ width: 720, height: 560 });
  await s.locator('[data-section="facts"]').click();
  await s.locator(".act-forget").first().waitFor();
  return s;
}

test("the small buttons of Memory answer the pointer like the buttons of Settings, and the armed one stays red", async () => {
  const e = (engine = await Engine.start());
  const s = await openFacts(e);
  expect(await answers(s, s.locator(".act-edit").first())).toEqual(BOX);
  expect(await answers(s, s.locator(".act-forget").first())).toEqual(BOX);
  expect(await answers(s, s.locator("#mem-back"))).toEqual(WORDS);
  const calm = await lookOf(s.locator(".act-forget").first());
  await s.locator(".act-forget").first().click();
  const armed = s.locator(".act-forget.armed");
  expect((await lookOf(armed)).fill).not.toBe(calm.fill);
  expect(await answers(s, armed)).toEqual(BOX);
  await s.locator(".act-edit").nth(1).click();
  await s.locator(".inline-editor textarea").waitFor();
  await e.shot(s, "memory-small-controls");
}, T);

test("the way back and the cross of the tasks window answer the pointer like the rest", async () => {
  const e = (engine = await Engine.start());
  await e.context.route((u) => u.pathname === "/tasks", (route) => route.fulfill({ json: { mode: "auto", tasks: [] } }));
  const s = await e.open("tasks", "tasks.html");
  await s.setViewportSize({ width: 384, height: 400 });
  const cross = s.getByRole("button", { name: "Hide Tasks" });
  await cross.waitFor();
  expect(await answers(s, cross)).toEqual(BOX);
  const box = await cross.boundingBox();
  expect([box?.width, box?.height]).toEqual([22, 22]);
  await e.shot(s, "tasks-small-controls");
}, T);
