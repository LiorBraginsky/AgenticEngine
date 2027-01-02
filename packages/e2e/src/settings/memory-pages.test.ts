import { afterAll, afterEach, expect, test } from "bun:test";
import type { FactsReply, NowReply } from "@agentic/contracts";
import type { Locator, Page, Route } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { startFull } from "./full-settings.js";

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

const NAMES = ["Right now", "History", "Facts", "Rules"];
const title = (s: Page): Promise<string> => s.locator("#settings-title").innerText();
const focused = (at: Locator): Promise<boolean> => at.evaluate((n) => n === n.ownerDocument.activeElement);
const comeBack = (s: Page): Promise<void> => s.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });

async function openMemory(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByRole("button", { name: "Memory", exact: true }).click();
  return s;
}

interface Kept { facts: string[]; now: string[]; posts: { path: string; body: unknown }[]; down: boolean; reads: number }
const idOf = (text: string): string => `00000000-0000-4000-8000-${Buffer.from(text).toString("hex").slice(0, 12).padEnd(12, "0")}`;

async function keep(e: Engine, facts: string[], now: string[] = []): Promise<Kept> {
  const kept: Kept = { facts, now, posts: [], down: false, reads: 0 };
  const answer = async (route: Route): Promise<void> => {
    if (kept.down) return route.abort();
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { fact_id?: string; line_id?: string };
      kept.posts.push({ path, body });
      kept.facts = kept.facts.filter((f) => idOf(f) !== body.fact_id);
      kept.now = kept.now.filter((l) => idOf(l) !== body.line_id);
      return route.fulfill({ status: 204 });
    }
    if (path === "/memory/facts") {
      kept.reads++;
      const reply: FactsReply = { facts: kept.facts.map((fact) => ({ id: idOf(fact), fact, provenance: "chat", scope: "global", expiry: null, confidence: 1, authored_by: "machine" })) };
      return route.fulfill({ json: reply });
    }
    if (path === "/memory/now") {
      const reply: NowReply = { on: true, lines: kept.now.map((text) => ({ id: idOf(text), section: "topic", text, day: "2026-12-24" })) };
      return route.fulfill({ json: reply });
    }
    return route.fallback();
  };
  await e.context.route((u) => u.pathname.startsWith("/memory/"), answer);
  return kept;
}

test("Memory in Settings, in its own window and in the palette lists the same four sections, and each opens under its own name", async () => {
  const e = (engine = await startFull());
  const s = await openMemory(e);
  const memory = await e.open("memory", "memory.html");
  const main = await e.open("main", "index.html");
  await main.locator("#pl-opt-memory").click();
  const words = async (p: Page): Promise<string[]> => p.locator(".mem-section").allInnerTexts();
  await main.locator(".mem-section").first().waitFor();
  expect((await words(s)).map((w) => w.split("\n")[0])).toEqual(NAMES);
  expect(await words(memory)).toEqual(await words(s));
  expect(await words(main)).toEqual(await words(s));

  const inside = { "Right now": "Choosing a train to Lviv", History: "Compare the two train tickets", Facts: "Works as a designer.", Rules: "Write or paste your rules" };
  for (const [name, text] of Object.entries(inside)) {
    await s.locator(".mem-section", { hasText: name }).click();
    await s.locator("#settings-main").getByText(text).waitFor();
    expect(await title(s)).toBe(name);
    await s.locator("#settings-back").click();
    expect(await title(s)).toBe("Memory");
    expect(await focused(s.locator(".mem-section", { hasText: name }))).toBe(true);
    await memory.locator(".mem-section", { hasText: name }).click();
    await memory.getByText(text).waitFor();
    await memory.keyboard.press("Escape");
  }
}, T);

test("facts in Settings: find one, and forget it only after a second click; leaving drops the question", async () => {
  const e = (engine = await startFull());
  const kept = await keep(e, ["Prefers tea", "Lives in Kyiv", "Works in Kyiv"]);
  const s = await openMemory(e);
  const open = async (): Promise<void> => { await s.locator('button[data-setting="facts"]').click(); await s.locator(".fact-row").first().waitFor(); };
  const forget = (text: string): Locator => s.locator(".fact-row", { hasText: text }).locator(".act-forget");
  await open();
  await forget("Prefers tea").click();
  expect(await s.locator(".act-forget.armed").count()).toBe(1);
  await s.locator("#settings-back").click();
  await open();
  expect(await s.locator(".act-forget.armed").count()).toBe(0);
  expect(kept.posts).toEqual([]);

  await s.getByRole("searchbox", { name: "Find a fact" }).fill("kyiv");
  expect(await s.locator(".fact-row:visible .fact-text").allInnerTexts()).toEqual(["Lives in Kyiv", "Works in Kyiv"]);
  await forget("Lives in Kyiv").click();
  await forget("Lives in Kyiv").click();
  await waitFor("the fact gone", async () => (await s.locator(".fact-row").count()) === 2 || undefined);
  expect(kept.posts).toEqual([{ path: "/memory/forget", body: { target_type: "fact", fact_id: idOf("Lives in Kyiv"), reason: "hatch-forget" } }]);
  expect(await s.locator(".fact-row:visible .fact-text").allInnerTexts()).toEqual(["Works in Kyiv"]);
  expect(await focused(s.locator(".fact-row", { hasText: "Works in Kyiv" }).locator(".act-edit"))).toBe(true);
}, T);

test("coming back to the Settings window reads the open section again, keeps an open question, and reads nothing on other pages", async () => {
  const e = (engine = await startFull());
  const kept = await keep(e, ["Prefers tea"], ["Trip to Lisbon"]);
  const s = await openMemory(e);
  await comeBack(s);
  await s.locator('button[data-setting="facts"]').click();
  await s.locator(".fact-row").waitFor();
  expect(kept.reads).toBe(1);
  kept.facts.push("Has a cat");
  await comeBack(s);
  await s.locator(".fact-row", { hasText: "Has a cat" }).waitFor();
  await s.locator(".act-forget").first().click();
  await comeBack(s);
  expect(await s.locator(".act-forget.armed").count()).toBe(1);
  expect(kept.reads).toBe(2);
  await s.locator("#settings-back").click();
  await s.locator('button[data-setting="now"]').click();
  await s.locator("[data-line-id]").waitFor();
  await s.getByRole("button", { name: "Delete" }).click();
  await s.getByRole("button", { name: "Delete this line?" }).click();
  await s.getByText("Nothing here yet.").waitFor();
  expect(kept.posts).toEqual([{ path: "/memory/now/remove", body: { line_id: idOf("Trip to Lisbon"), text: "Trip to Lisbon" } }]);
}, T);

test("the engine goes away while Facts is open: the page and the sidebar both say so, and both recover by themselves", async () => {
  const e = (engine = await startFull());
  const kept = await keep(e, ["Prefers tea"]);
  let down = false;
  await e.context.route((u) => u.pathname === "/settings", (route) => (down ? route.abort() : route.fallback()));
  const s = await openMemory(e);
  await s.locator('button[data-setting="facts"]').click();
  await s.locator(".fact-row").waitFor();
  kept.down = down = true;
  await s.locator("#mem-facts").getByText("Daemon unreachable").waitFor();
  await s.locator("#settings-sidebar").getByText("Engine unreachable").waitFor();
  expect(await s.locator(".fact-row").count()).toBe(0);
  kept.down = down = false;
  await s.locator(".fact-row").waitFor();
  await s.locator("#settings-sidebar").getByText("Engine connected").waitFor();
}, T);

test("a long history opens at the latest message and scrolls inside its page; a fact under an answer opens in Facts", async () => {
  const e = (engine = await startFull());
  const fact = "10000000-0000-4000-8000-000000000002";
  const messages = Array.from({ length: 30 }, (_, i) => ({
    id: `30000000-0000-4000-8000-0000000000${10 + i}`, role: i % 2 === 0 ? "assistant" : "user", content: `message ${30 - i}`, created_at: Date.UTC(2026, 11, 24, 9, 59 - i),
    ...(i === 0 ? { actions: [{ kind: "recalled", text: "Prefers trains to planes.", fact_id: fact }] } : {}),
  }));
  await e.context.route((u) => u.pathname === "/memory/conversation", (route) => route.fulfill({ json: { messages, next_before: null } }));
  const s = await openMemory(e);
  await s.setViewportSize({ width: 640, height: 480 });
  await s.locator('button[data-setting="history"]').click();
  const last = s.locator(".feed-row", { hasText: "message 30" });
  await last.waitFor();
  const place = await s.evaluate(`(() => {
    const feed = document.getElementById("mem-history"), main = document.getElementById("settings-main"), row = [...feed.querySelectorAll(".feed-row")].at(-1).getBoundingClientRect();
    return { below: feed.scrollTop > 0, page: main.scrollHeight - main.clientHeight, seen: row.bottom <= main.getBoundingClientRect().bottom, sideways: main.scrollWidth - main.clientWidth };
  })()`);
  expect(place).toEqual({ below: true, page: 0, seen: true, sideways: 0 });
  await last.locator(".feed-acts-toggle").click();
  await last.getByRole("button", { name: "Prefers trains to planes." }).click();
  const opened = s.locator(".fact-row.fact-opened");
  await opened.waitFor();
  expect([await title(s), await opened.locator(".fact-text").innerText(), await focused(opened)]).toEqual(["Facts", expect.stringContaining("Prefers trains to planes."), true]);
}, T);

test("the newest message of History can be read above a notice", async () => {
  const e = (engine = await startFull());
  const messages = Array.from({ length: 30 }, (_, i) => ({ id: `30000000-0000-4000-8000-0000000000${10 + i}`, role: "user", content: `message ${30 - i}`, created_at: Date.UTC(2026, 11, 24, 9, 59 - i) }));
  await e.context.route((u) => u.pathname === "/memory/conversation", (route) => route.fulfill({ json: { messages, next_before: null } }));
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 640, height: 480 });
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByRole("button", { name: "General", exact: true }).click();
  await s.locator('#settings-main [name="hotkey-voice"]').click();
  await s.keyboard.press("Alt+J");
  await s.locator("[data-toast]").getByRole("button", { name: "Undo" }).waitFor();
  await s.locator("#settings-sidebar").getByRole("button", { name: "Memory", exact: true }).click();
  await s.locator('button[data-setting="history"]').click();
  const last = s.locator(".feed-row", { hasText: "message 30" });
  await last.waitFor();
  await s.keyboard.press("Meta+z");
  const notice = s.locator("[data-toast]");
  await notice.waitFor();
  await s.locator("#mem-history").evaluate((n) => { n.scrollTop = n.scrollHeight; });
  const at = (await last.boundingBox())!;
  expect(at.y + at.height).toBeLessThanOrEqual((await notice.boundingBox())!.y);
}, T);

test("History is never wider than its window, also in the moment it opens beside a scroll bar", async () => {
  const e = (engine = await startFull());
  const s = await openMemory(e);
  await s.setViewportSize({ width: 640, height: 480 });
  await s.locator("#settings-main[data-bar]").waitFor();
  const sideways = await s.evaluate(`(() => {
    const main = document.getElementById("settings-main"), wide = () => main.scrollWidth - main.clientWidth;
    document.querySelector('button[data-setting="history"]').click();
    const atOnce = wide();
    return new Promise((done) => requestAnimationFrame(() => setTimeout(() => done({ atOnce, drawn: wide() }))));
  })()`);
  expect(sideways).toEqual({ atOnce: 0, drawn: 0 });
}, T);

test("the results of a search can be scrolled when it starts on the History page", async () => {
  const e = (engine = await startFull());
  const s = await openMemory(e);
  await s.setViewportSize({ width: 640, height: 480 });
  await s.locator('button[data-setting="history"]').click();
  await s.getByPlaceholder("Find a setting").fill("m");
  const scrolls = await s.locator("#settings-main").evaluate((n) => { n.scrollTop = 200; return n.scrollTop > 0 && n.ownerDocument.defaultView?.getComputedStyle(n).overflowY; });
  expect(scrolls).toBe("auto");
}, T);

test("Rules in Settings: unsaved text stays over Back and over coming back to the window, and a rule told meanwhile is offered", async () => {
  const e = (engine = await startFull());
  let text = "- Always include prices.\n";
  await e.context.route((u) => u.pathname === "/settings/rules", (route) => route.fulfill({ json: { text, unused: 0, notices: [] } }));
  const s = await openMemory(e);
  await s.locator('button[data-setting="rules"]').click();
  const field = s.getByRole("textbox", { name: "Rules" });
  await waitFor("the rules", async () => (await field.inputValue()) === text || undefined);
  await field.fill("Always inc");
  await field.press("Escape");
  await comeBack(s);
  await s.locator("#settings-back").click();
  text += "- No jokes.\n";
  await s.locator('button[data-setting="rules"]').click();
  await s.getByText("Rules changed meanwhile. Your text is not saved yet.").waitFor();
  expect(await field.inputValue()).toBe("Always inc");
  expect(await s.getByLabel("New in the rules").innerText()).toBe("- No jokes.");
  await s.getByRole("button", { name: "Use the newer text" }).click();
  expect([await field.inputValue(), await focused(field)]).toEqual([text, true]);
  await s.getByRole("button", { name: "Put my text back" }).click();
  expect(await field.inputValue()).toBe("Always inc");
  await s.getByRole("button", { name: "Use the newer text" }).click();
  await field.press("End");
  await field.pressSequentially("x");
  await s.getByRole("button", { name: "Cancel" }).click();
  expect(await field.inputValue()).toBe(text);
  expect(await s.locator("#rules-root button").count()).toBe(0);
}, T);

test("Rules in Settings: Try again brings the text and the keys to the field, and a later failed read leaves both there", async () => {
  const e = (engine = await startFull());
  let down = true;
  await e.context.route((u) => u.pathname === "/settings/rules", (route) => (down ? route.abort() : route.fulfill({ json: { text: "One", unused: 0, notices: [] } })));
  const s = await openMemory(e);
  await s.locator('button[data-setting="rules"]').click();
  const again = s.getByRole("button", { name: "Try again" });
  await again.waitFor();
  const field = s.getByRole("textbox", { name: "Rules" });
  expect(await field.isVisible()).toBe(false);
  down = false;
  await again.click();
  await field.waitFor();
  await waitFor("the keys in the field", async () => (await focused(field)) || undefined);
  down = true;
  await comeBack(s);
  await again.waitFor();
  await s.keyboard.press("End");
  await s.keyboard.type(" and more");
  expect(await field.inputValue()).toBe("One and more");
}, T);

test("many words find Rules", async () => {
  const e = (engine = await startFull());
  const s = await openMemory(e);
  for (const words of ["always", "never", "instructions", "habits", "preferences", "text file", "prompt"]) {
    await s.getByPlaceholder("Find a setting").fill(words);
    expect({ words, found: await s.locator(".st-found").getByText("Write or change your rules").count() }).toEqual({ words, found: 1 });
  }
}, T);

test("hiding the window drops an open question, in Settings and in the Memory window", async () => {
  const e = (engine = await startFull());
  const kept = await keep(e, ["Prefers tea"]);
  const s = await openMemory(e);
  const memory = await e.open("memory", "memory.html");
  const show = (p: Page, on: boolean): Promise<void> => p.evaluate(`(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: ${String(!on)} });
    document.dispatchEvent(new Event("visibilitychange"));
  })()`);
  for (const p of [s, memory]) {
    await p.locator(".mem-section", { hasText: "Facts" }).click();
    await p.locator(".act-forget").click();
    expect(await p.locator(".act-forget.armed").count()).toBe(1);
    await show(p, false);
    expect(await p.locator(".act-forget.armed").count()).toBe(0);
    await show(p, true);
    expect(await p.locator(".act-forget").innerText()).toBe("Forget fact");
  }
  expect(kept.posts).toEqual([]);
}, T);

test("a long word without spaces in Find does not widen the page", async () => {
  const e = (engine = await startFull());
  const s = await openMemory(e);
  await s.locator('button[data-setting="facts"]').click();
  await s.getByRole("searchbox", { name: "Find a fact" }).fill("w".repeat(300));
  await s.getByText("No fact with").waitFor();
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth - n.clientWidth)).toBe(0);
}, T);
