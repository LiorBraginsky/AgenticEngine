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

interface Look { fill: string; layer: string; size: string; line: string }
const lookOf = (at: Locator): Promise<Look> => at.evaluate((el) => {
  const css = (globalThis as unknown as { getComputedStyle(e: unknown): Record<string, string> }).getComputedStyle(el);
  return { fill: css["backgroundColor"]!, layer: css["backgroundImage"]!, size: css["backgroundSize"]!, line: css["textDecorationLine"]! };
});

async function answers(s: Page, at: Locator): Promise<"nothing" | "wash" | "curtain" | "tone" | "line" | "several"> {
  await s.mouse.move(1, 1);
  const rest = await lookOf(at);
  expect(rest.line).toBe("none");
  expect(rest.layer === "none" || rest.size.startsWith("0%") || rest.size === "100% 0%").toBe(true);
  await at.hover();
  const over = await lookOf(at);
  const seen = [
    ...(over.fill !== rest.fill ? ["wash" as const] : []),
    ...(rest.size === "100% 0%" && over.size === "100% 100%" ? ["curtain" as const] : []),
    ...(rest.layer === "none" && over.layer !== "none" ? ["tone" as const] : []),
    ...(over.line === "underline" || (rest.size === "0% 1.5px" && over.size === "100% 1.5px") ? ["line" as const] : []),
  ];
  return seen.length > 1 ? "several" : (seen[0] ?? "nothing");
}

async function openFacts(e: Engine): Promise<Page> {
  const facts = ["Prefers tea", "Lives in Kyiv"].map((fact, i) => ({ id: `f${i + 1}`, fact, provenance: "chat", scope: "user", expiry: null, confidence: 1, authored_by: "agent" }));
  await e.context.route((u) => u.pathname === "/memory/facts", (route) => route.fulfill({ json: { facts } }));
  const s = await e.open("memory", "memory.html");
  await s.emulateMedia({ reducedMotion: "reduce" });
  await s.setViewportSize({ width: 720, height: 560 });
  await s.locator('[data-section="facts"]').click();
  await s.locator(".act-forget").first().waitFor();
  return s;
}

test("the small buttons of Memory answer the pointer like the buttons of Settings, and the armed one stays red", async () => {
  const e = (engine = await Engine.start());
  const s = await openFacts(e);
  expect(await answers(s, s.locator(".act-edit").first())).toBe("wash");
  expect(await answers(s, s.locator(".act-forget").first())).toBe("curtain");
  expect(await answers(s, s.locator("#mem-back"))).toBe("line");
  const calm = await lookOf(s.locator(".act-forget").first());
  await s.locator(".act-forget").first().click();
  const armed = s.locator(".act-forget.armed");
  expect((await lookOf(armed)).fill).not.toBe(calm.fill);
  expect(await answers(s, armed)).toBe("curtain");
  await s.setViewportSize({ width: 480, height: 560 });
  const sideways = await s.locator("#mem-facts").evaluate((el) => {
    const { scrollWidth, clientWidth } = el as unknown as { scrollWidth: number; clientWidth: number };
    return scrollWidth - clientWidth;
  });
  expect(sideways).toBe(0);
  await s.locator(".act-edit").nth(1).click();
  await s.locator(".inline-editor textarea").waitFor();
}, T);

test("the way back and the cross of the tasks window answer the pointer like the rest", async () => {
  const e = (engine = await Engine.start());
  const at = Date.now();
  const task = {
    id: "11111111-1111-4111-8111-000000000001", title: "Compare three note apps", status: "waiting", reason: null, retryAt: null, doing: null, resultLine: null,
    cost: { usd: 0.05, unknownCalls: 0 }, createdAt: at, updatedAt: at, endedAt: null,
    card: { n: 6, hash: "hash-a", answers: ["deny", "always", "once"], ask: { kind: "file", path: "/Users/dana/Documents/Notes.md", exists: false, cloud: false, content: { text: "# Notes", truncated: false } } },
  };
  await e.context.route((u) => u.pathname === "/tasks", (route) => route.fulfill({ json: { mode: "auto", tasks: [task] } }));
  const s = await e.open("tasks", "tasks.html");
  await s.emulateMedia({ reducedMotion: "reduce" });
  await s.setViewportSize({ width: 384, height: 400 });
  const back = s.getByRole("button", { name: "Tasks", exact: true });
  await back.waitFor();
  expect(await answers(s, back)).toBe("line");
  const cross = s.getByRole("button", { name: "Hide Tasks" });
  expect(await answers(s, cross)).toBe("tone");
  const box = await cross.boundingBox();
  expect([box?.width, box?.height]).toEqual([22, 22]);
  await back.click();
  await s.getByRole("heading", { name: "Tasks", exact: true }).waitFor();
}, T);
