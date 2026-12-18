/**
 * Memory inside the palette: the Memory row shows Memory's home in the palette's body (no window);
 * a section opens there; Esc and Back go one level back (section → home → commands) and the
 * focus follows; typing cannot start a turn while Memory is shown; a fact in a reply's memory
 * line opens Facts at that fact; the chat is as it was after leaving Memory.
 * happy-dom via test-setup/dom-preload; a fake daemon behind fetchFn.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPalette, type Palette, type PaletteCommand } from "./palette.js";
import { createPaletteMemory, type PaletteMemory } from "./memory-view.js";
import { createConversationFeed } from "../conversation/feed.js";
import { fakeConversation, history, type FakeConversation } from "../conversation/fake-daemon.test-util.js";
import type { DistilledFactView } from "../memory/types.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const TEA = "11111111-1111-4111-8111-111111111111";
const CITY = "33333333-3333-4333-8333-333333333333";

let host: HTMLElement | undefined;
let mem: PaletteMemory | undefined;
afterEach(() => { mem?.close(); mem = undefined; host?.remove(); host = undefined; });

function fact(id: string, text: string): DistilledFactView {
  return { id, fact: text, provenance: "thread:6f1c2d3e-aaaa-bbbb-cccc-000000000001", scope: "global", expiry: null, confidence: 1, authored_by: "machine" };
}

function daemon(conv: FakeConversation): (url: string, init?: RequestInit) => Promise<Response> {
  const facts = [fact(TEA, "Prefers tea"), fact(CITY, "Lives in Kyiv")];
  return (url) => {
    const u = new URL(url);
    if (u.pathname === "/memory/facts") return Promise.resolve(Response.json({ facts }));
    if (u.pathname === "/memory/threads") return Promise.resolve(Response.json({ threads: [] }));
    return Promise.resolve(Response.json(conv.page(u.searchParams.get("before") ?? undefined, Number(u.searchParams.get("limit") ?? "30"))));
  };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

function setup(messages = history(6, NOW)) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const conv = fakeConversation(messages);
  const asked: string[] = [];
  const commands: PaletteCommand[] = [];
  const p: Palette = createPalette(host, {
    onAsk: (t) => asked.push(t),
    onCommand: (c) => commands.push(c),
    onCopy: () => {},
    busy: () => false,
    feed: createConversationFeed({ loadPage: conv.loadPage }),
    memory: (exit) => {
      mem = createPaletteMemory({ api: { fetchFn: daemon(conv), baseUrl: "http://127.0.0.1:7777", token: "TOK" }, exit, pollMs: 3_600_000, now: () => NOW });
      return mem;
    },
  });
  const q = <T extends HTMLElement>(sel: string): T => p.root.querySelector<T>(sel)!;
  const esc = (): void => {
    (document.activeElement ?? q(".pl-mem")).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
  };
  const openMemoryRow = (): void => q(".pl-item[data-id='memory']").click();
  return { p, asked, commands, q, esc, openMemoryRow };
}

test("the Memory row shows Memory's home inside the palette: sections, a title row for the field, the focus on the first section", () => {
  const { p, commands, q, openMemoryRow } = setup();
  openMemoryRow();
  expect(commands).toEqual([]); // no window is asked for
  expect(p.view()).toBe("memory");
  expect(q(".pl-mem").hidden).toBe(false);
  expect(q(".pl-list").hidden).toBe(true);
  expect(p.input.hidden).toBe(true);
  expect(q(".pl-mem-head").hidden).toBe(false);
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(q(".pl-mem-crumb").hidden).toBe(true);
  expect([...p.root.querySelectorAll<HTMLElement>(".mem-section")].map((s) => s.dataset.section)).toEqual(["history", "facts"]);
  expect(document.activeElement).toBe(q(".mem-section[data-section='history']"));
  const back = q<HTMLButtonElement>(".pl-mem-back");
  expect(back.tagName).toBe("BUTTON");
  expect(back.hidden).toBe(false);
  expect(back.getAttribute("aria-label")).toBe("Back to commands");
  expect(q(".pl-primary").textContent).toContain("Back");
  expect(q(".pl-actions-btn").hidden).toBe(true);
});

test("a section opens in the palette with its name in the title row; History shows the conversation, Facts the facts", async () => {
  const { q, openMemoryRow } = setup();
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  await settle();
  expect(q(".pl-mem-title").textContent).toBe("History");
  expect(q(".pl-mem-title").getAttribute("aria-live")).toBe("polite");
  expect(q(".pl-mem-crumb").hidden).toBe(false);
  expect(q(".pl-mem-back").getAttribute("aria-label")).toBe("Back to Memory");
  expect(document.activeElement).toBe(q(".pl-mem-back"));
  expect(q(".mem-feed").hidden).toBe(false);
  expect(q(".mem-feed").querySelectorAll(".feed-row").length).toBe(6);
  q(".pl-mem-back").click();
  q(".mem-section[data-section='facts']").click();
  await settle();
  expect(q(".pl-mem-title").textContent).toBe("Facts");
  expect([...q(".mem-facts").querySelectorAll(".fact-text")].map((e) => e.textContent)).toEqual(["Prefers tea", "Lives in Kyiv"]);
});

test("Esc goes one level back: section → Memory's home → commands, the focus following; Back does the same", async () => {
  const { p, q, esc, openMemoryRow } = setup();
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  esc();
  expect(p.view()).toBe("memory");
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(document.activeElement).toBe(q(".mem-section[data-section='facts']"));
  esc();
  expect(p.view()).toBe("root");
  expect(q(".pl-mem").hidden).toBe(true);
  expect(q(".pl-mem-head").hidden).toBe(true);
  expect(p.input.hidden).toBe(false);
  expect(document.activeElement).toBe(p.input);
  // Esc at the commands keeps its meaning (the field's key handling).
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  q(".pl-mem-back").click();
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  q(".pl-mem-back").click();
  expect(p.view()).toBe("root");
  expect(document.activeElement).toBe(p.input);
  // The footer's Back and the palette's own Esc handling step back too.
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  q(".pl-primary").click();
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(p.handleKey({ key: "Escape" })).toBe(true);
  expect(p.view()).toBe("root");
});

test("typing in Memory cannot start a turn", async () => {
  const { p, asked, q, openMemoryRow } = setup();
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  await settle();
  for (const key of ["h", "i", "Enter", "Tab"]) {
    document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event);
    expect(p.handleKey({ key })).toBe(false);
  }
  expect(asked).toEqual([]);
  expect(p.view()).toBe("memory");
  expect(p.input.value).toBe("");
});

test("a fact in a reply's memory line opens Memory → Facts in the palette, that fact marked and focused", async () => {
  const msgs = history(4, NOW);
  msgs[3] = { ...msgs[3]!, actions: [{ kind: "recalled", text: "Prefers tea", fact_id: TEA }] };
  const { p, q } = setup(msgs);
  await settle();
  p.handleKey({ key: "Enter" }); // the conversation row, nothing typed: the chat opens
  expect(p.view()).toBe("chat");
  q(".pl-chat .feed-acts-toggle").click();
  q<HTMLButtonElement>(".pl-chat .feed-act-fact").click();
  await settle();
  expect(p.view()).toBe("memory");
  expect(q(".pl-mem-title").textContent).toBe("Facts");
  const opened = q(".mem-facts .fact-row.fact-opened");
  expect(opened.querySelector(".fact-text")?.textContent).toBe("Prefers tea");
  expect(document.activeElement).toBe(opened);
});

test("the chat is as it was after leaving Memory; a turn that starts while Memory is shown takes the palette to the chat", async () => {
  const { p, q, esc, openMemoryRow } = setup();
  await settle();
  p.requestStarted("what is new?");
  p.answer("Nothing much.");
  const chatText = (): string[] => [...p.root.querySelectorAll(".pl-chat .turn")].map((e) => e.textContent ?? "");
  const before = chatText();
  expect(before.slice(-2)).toEqual(["what is new?", "Nothing much."]);
  p.popToRoot();
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  await settle();
  esc();
  esc();
  expect(p.view()).toBe("root");
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
  expect(chatText()).toEqual(before);
  // A spoken turn while Memory is on screen: the chat shows it, Memory steps aside.
  openMemoryRow();
  p.requestStarted("and now?");
  expect(p.view()).toBe("chat");
  expect(q(".pl-mem").hidden).toBe(true);
  expect(p.input.hidden).toBe(false);
  expect(mem?.view()).toBe("home");
});

test("Memory's styles are scoped: every rule of memory-view.css is under .mem-root", () => {
  const css = readFileSync(join(import.meta.dir, "..", "memory", "memory-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...css.matchAll(/(^|})\s*([^{}@]+)\{/g)].flatMap((m) => m[2]!.split(",").map((s) => s.trim()));
  expect(selectors.length).toBeGreaterThan(20);
  for (const s of selectors) expect(s.startsWith(".mem-root ")).toBe(true);
});
