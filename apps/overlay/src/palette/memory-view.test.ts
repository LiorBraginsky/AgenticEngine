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

interface Asked { pages: number; posts: { path: string; body: Record<string, unknown> }[] }

function daemon(conv: FakeConversation, asked: Asked = { pages: 0, posts: [] }): (url: string, init?: RequestInit) => Promise<Response> {
  let facts = [fact(TEA, "Prefers tea"), fact(CITY, "Lives in Kyiv")];
  return (url, init) => {
    const u = new URL(url);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      asked.posts.push({ path: u.pathname, body });
      if (u.pathname === "/memory/forget") facts = facts.filter((f) => f.id !== body.fact_id);
      if (u.pathname === "/memory/edit") facts = facts.map((f) => (f.id === body.fact_id ? { ...f, fact: String(body.replacement) } : f));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (u.pathname === "/memory/facts") return Promise.resolve(Response.json({ facts }));
    if (u.pathname === "/memory/threads") return Promise.resolve(Response.json({ threads: [] }));
    asked.pages++;
    return Promise.resolve(Response.json(conv.page(u.searchParams.get("before") ?? undefined, Number(u.searchParams.get("limit") ?? "30"))));
  };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

function fakeTimer() {
  const running = new Set<number>();
  let next = 0;
  return {
    running,
    set: (): ReturnType<typeof setInterval> => { running.add(++next); return next as unknown as ReturnType<typeof setInterval>; },
    clear: (h: ReturnType<typeof setInterval>): void => { running.delete(h as unknown as number); },
  };
}

interface SetupOpts { taken?: readonly string[]; hostKey?: (e: KeyboardEvent) => boolean; openWindow?: () => void; openSettings?: () => void }

function setup(messages = history(6, NOW), opts: SetupOpts = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const conv = fakeConversation(messages);
  const asked: string[] = [];
  const commands: PaletteCommand[] = [];
  const daemonAsked: Asked = { pages: 0, posts: [] };
  const timer = fakeTimer();
  const clock = { now: NOW };
  const p: Palette = createPalette(host, {
    onAsk: (t) => asked.push(t),
    onCommand: (c) => commands.push(c),
    onCopy: () => {},
    busy: () => false,
    feed: createConversationFeed({ loadPage: conv.loadPage }),
    memory: (exit) => {
      mem = createPaletteMemory({
        api: { fetchFn: daemon(conv, daemonAsked), baseUrl: "http://127.0.0.1:7777", token: "TOK" },
        exit,
        pollMs: 3_600_000,
        timer,
        now: () => clock.now,
        ...(opts.hostKey === undefined ? {} : { hostKey: opts.hostKey }),
        ...(opts.openWindow === undefined ? {} : { openWindow: opts.openWindow, ownShortcuts: () => Promise.resolve(opts.taken ?? []) }),
        ...(opts.openSettings === undefined ? {} : { openSettings: opts.openSettings }),
      });
      return mem;
    },
  });
  const q = <T extends HTMLElement>(sel: string): T => p.root.querySelector<T>(sel)!;
  const key = (k: string, at: EventTarget = document.activeElement ?? document.body): void => {
    at.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true }) as unknown as Event);
  };
  const esc = (): void => key("Escape", document.activeElement ?? q(".pl-mem"));
  const openMemoryRow = (): void => q(".pl-item[data-id='memory']").click();
  return { p, asked, commands, q, esc, key, openMemoryRow, conv, daemonAsked, timer, clock };
}

test("the Memory row shows Memory's home inside the palette: sections, a title row for the field, the focus on the first section", () => {
  const { p, commands, q, openMemoryRow } = setup();
  openMemoryRow();
  expect(commands).toEqual([]);
  expect(p.view()).toBe("memory");
  expect(q(".pl-mem").hidden).toBe(false);
  expect(q(".pl-list").hidden).toBe(true);
  expect(p.input.hidden).toBe(true);
  expect(q(".pl-mem-head").hidden).toBe(false);
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(q(".pl-mem-crumb").hidden).toBe(true);
  expect([...p.root.querySelectorAll<HTMLElement>(".mem-section")].map((s) => s.dataset.section)).toEqual(["now", "history", "facts", "rules"]);
  expect(document.activeElement).toBe(q(".mem-section[data-section='now']"));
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
  expect(q(".pl-mem-title").textContent).toBe("Memory, History");
  expect(q(".pl-mem-title").getAttribute("aria-live")).toBe("polite");
  expect(q(".pl-mem-crumb").hidden).toBe(false);
  expect(q(".pl-mem-back").getAttribute("aria-label")).toBe("Back to Memory");
  expect(document.activeElement).toBe(q(".pl-mem-back"));
  expect(q(".mem-feed").hidden).toBe(false);
  expect(q(".mem-feed").querySelectorAll(".feed-row").length).toBe(6);
  q(".pl-mem-back").click();
  q(".mem-section[data-section='facts']").click();
  await settle();
  expect(q(".pl-mem-title").textContent).toBe("Memory, Facts");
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
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  q(".pl-mem-back").click();
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  q(".pl-mem-back").click();
  expect(p.view()).toBe("root");
  expect(document.activeElement).toBe(p.input);
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  q(".pl-primary").click();
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(p.handleKey({ key: "Escape" })).toBe(false);
  expect(p.view()).toBe("memory");
  esc();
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
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
  q(".pl-chat .feed-acts-toggle").click();
  q<HTMLButtonElement>(".pl-chat .feed-act-fact").click();
  await settle();
  expect(p.view()).toBe("memory");
  expect(q(".pl-mem-title").textContent).toBe("Memory, Facts");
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
  openMemoryRow();
  p.requestStarted("and now?");
  expect(p.view()).toBe("chat");
  expect(q(".pl-mem").hidden).toBe(true);
  expect(p.input.hidden).toBe(false);
  expect(mem?.view()).toBe("home");
});

test("Memory's styles are scoped: every rule of memory-view.css is under .mem-root, inside @media blocks too", () => {
  const css = readFileSync(join(import.meta.dir, "..", "memory", "memory-view.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...css.matchAll(/(^|[{}])\s*([^{}]+)\{/g)]
    .map((m) => m[2]!.trim())
    .filter((s) => !s.startsWith("@"))
    .flatMap((s) => s.split(",").map((x) => x.trim()));
  expect(selectors.length).toBeGreaterThan(20);
  expect(selectors).toContain(".mem-root .fact-list");
  for (const s of selectors) expect(s.startsWith(".mem-root ")).toBe(true);
});

const facts = (q: <T extends HTMLElement>(sel: string) => T): string[] => [...q(".mem-facts").querySelectorAll(".fact-text")].map((e) => e.textContent ?? "");
const factRow = (q: <T extends HTMLElement>(sel: string) => T, text: string): HTMLElement =>
  [...q(".mem-facts").querySelectorAll<HTMLElement>(".fact-row")].find((r) => r.querySelector(".fact-text")?.textContent === text)!;

test("Forget on a fact in the palette: it asks first, then forgets; the focus goes to the next fact, else Back, and Esc still goes back", async () => {
  const { p, q, esc, openMemoryRow, daemonAsked } = setup();
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  const forget = factRow(q, "Prefers tea").querySelector<HTMLButtonElement>(".act-forget")!;
  forget.focus();
  forget.click();
  expect(forget.textContent).toContain("Release the reference?");
  expect(p.asking()).toBe(true);
  expect(daemonAsked.posts).toEqual([]);
  forget.click();
  await settle();
  expect(daemonAsked.posts.map((x) => x.path)).toEqual(["/memory/forget"]);
  expect(facts(q)).toEqual(["Lives in Kyiv"]);
  expect(p.asking()).toBe(false);
  expect(document.activeElement).toBe(factRow(q, "Lives in Kyiv").querySelector(".act-edit"));
  const last = factRow(q, "Lives in Kyiv").querySelector<HTMLButtonElement>(".act-forget")!;
  last.focus();
  last.click();
  last.click();
  await settle();
  expect(facts(q)).toEqual([]);
  expect(document.activeElement).toBe(q(".pl-mem-back"));
  esc();
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(p.view()).toBe("memory");
});

test("an edited fact keeps the focus on its row; Esc goes back from there", async () => {
  const { q, esc, openMemoryRow } = setup();
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  factRow(q, "Lives in Kyiv").querySelector<HTMLButtonElement>(".act-edit")!.click();
  q<HTMLTextAreaElement>(".mem-facts textarea").value = "Lives in Lviv";
  const save = q<HTMLButtonElement>(".mem-facts .act-save");
  save.focus();
  save.click();
  await settle();
  expect(facts(q)).toEqual(["Prefers tea", "Lives in Lviv"]);
  expect(document.activeElement).toBe(factRow(q, "Lives in Lviv").querySelector(".act-edit"));
  esc();
  expect(q(".pl-mem-title").textContent).toBe("Memory");
});

test("the focus fallen to <body> (a click on nothing) does not strand the keys: Esc at the document still goes back", async () => {
  const { p, q, key, openMemoryRow } = setup();
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
  key("Escape", document.body);
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  key("Escape", document.body);
  expect(p.view()).toBe("root");
  expect(document.activeElement).toBe(p.input);
  key("Escape", document.body);
  expect(p.view()).toBe("root");
});

test("a fact deleted in Memory loses its text in the chat too, on a page older than the newest", async () => {
  const msgs = history(70, NOW);
  const at = msgs.findIndex((m) => m.id === "m21");
  msgs[at] = { ...msgs[at]!, actions: [{ kind: "recalled", text: "Prefers tea", fact_id: TEA }] };
  const { p, q, esc, openMemoryRow, conv } = setup(msgs);
  await settle();
  p.handleKey({ key: "Enter" });
  await settle();
  q(".pl-chat").dispatchEvent(new window.Event("scroll") as unknown as Event);
  await settle();
  const toggle = ".pl-chat .feed-row[data-key='m21'] .feed-acts-toggle";
  q(toggle).click();
  expect(q(".pl-chat").textContent).toContain("Prefers tea");
  p.popToRoot();
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  conv.all[at] = { ...msgs[at]!, actions: [{ kind: "recalled" }] };
  const forget = factRow(q, "Prefers tea").querySelector<HTMLButtonElement>(".act-forget")!;
  forget.click();
  forget.click();
  await settle();
  esc();
  esc();
  expect(p.view()).toBe("root");
  await settle();
  p.handleKey({ key: "Enter" });
  await settle();
  expect(q(".pl-chat .feed-row[data-key='m21']").textContent).toContain("Recalled 1 fact");
  expect(q(".pl-chat").textContent).not.toContain("Prefers tea");
  expect(q(toggle)).toBeNull();
});

test("a turn starting while Memory is shown leaves it through the one exit: the focus is in the field, the poll and keys stop, no question stays", async () => {
  const { p, q, key, openMemoryRow, timer } = setup();
  await settle();
  openMemoryRow();
  expect(timer.running.size).toBe(1);
  q(".mem-section[data-section='facts']").click();
  await settle();
  const forget = factRow(q, "Prefers tea").querySelector<HTMLButtonElement>(".act-forget")!;
  forget.focus();
  forget.click();
  p.requestStarted("what is new?");
  expect(p.view()).toBe("chat");
  expect(document.activeElement).toBe(p.input);
  expect(timer.running.size).toBe(0);
  expect(p.asking()).toBe(false);
  expect(mem?.view()).toBe("home");
  key("Escape", document.body);
  expect(p.view()).toBe("chat");
  p.answer("ok");
  p.popToRoot();
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  p.failed("No answer this time.");
  expect(p.view()).toBe("chat");
  expect(document.activeElement).toBe(p.input);
  expect(timer.running.size).toBe(0);
});

test("hidden in Memory: the poll stops and an armed Forget closes; shown again: Memory where it was, the poll back, the focus inside", async () => {
  const { p, q, key, openMemoryRow, timer } = setup();
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  expect(timer.running.size).toBe(1);
  const forget = factRow(q, "Prefers tea").querySelector<HTMLButtonElement>(".act-forget")!;
  forget.click();
  expect(p.asking()).toBe(true);
  p.hidden();
  expect(timer.running.size).toBe(0);
  expect(p.asking()).toBe(false);
  expect(forget.textContent).toBe("Forget fact");
  key("Escape", document.body);
  expect(q(".pl-mem-title").textContent).toBe("Memory, Facts");
  p.hidden();
  (document.activeElement as HTMLElement | null)?.blur();
  p.focus();
  await settle();
  expect(timer.running.size).toBe(1);
  expect(p.view()).toBe("memory");
  expect(q(".pl-mem-title").textContent).toBe("Memory, Facts");
  expect(facts(q)).toEqual(["Prefers tea", "Lives in Kyiv"]);
  expect(q(".pl-mem-head").contains(document.activeElement) || q(".pl-mem").contains(document.activeElement)).toBe(true);
  key("Escape");
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  key("Escape");
  expect(p.view()).toBe("root");
  p.hidden();
  p.focus();
  expect(timer.running.size).toBe(0);
});

test("summoned while in History: the conversation is fetched once, not twice", async () => {
  const { p, q, conv, openMemoryRow, daemonAsked } = setup();
  await settle();
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  await settle();
  p.hidden();
  const before = conv.asked.length + daemonAsked.pages;
  p.focus();
  await settle();
  expect(conv.asked.length + daemonAsked.pages - before).toBe(1);
});

test("the host's keys come first in Memory: voice's Esc is not a step back, and every key reaches the host", async () => {
  let voice = true;
  const seen: string[] = [];
  const { q, key, openMemoryRow } = setup(history(6, NOW), {
    hostKey: (e) => {
      seen.push(e.key);
      if (e.key === "Escape" && voice) { voice = false; e.preventDefault(); return true; }
      return false;
    },
  });
  openMemoryRow();
  q(".mem-section[data-section='history']").click();
  await settle();
  key("Escape");
  expect(q(".pl-mem-title").textContent).toBe("Memory, History");
  key("ArrowDown");
  key("Escape");
  expect(q(".pl-mem-title").textContent).toBe("Memory");
  expect(seen).toEqual(["Escape", "ArrowDown", "Escape"]);
});

test("opening Memory is announced, and its heading reads \"Memory, <section>\"", async () => {
  const { p, q, openMemoryRow } = setup();
  openMemoryRow();
  expect(p.root.querySelector(".pl-sr[role='status']")?.textContent?.replace("\u200b", "")).toBe("Memory");
  q(".mem-section[data-section='history']").click();
  const heading = q(".pl-mem-title");
  expect(heading.tagName).toBe("H2");
  expect(heading.textContent).toBe("Memory, History");
  expect(heading.querySelector(".pl-sr")?.textContent).toBe("Memory, ");
  expect(q(".pl-mem-crumb").getAttribute("aria-hidden")).toBe("true");
});

function cmdO(at: EventTarget = document.activeElement ?? document.body, mod: "metaKey" | "ctrlKey" = "metaKey"): KeyboardEvent {
  const e = new window.KeyboardEvent("keydown", { key: "o", [mod]: true, bubbles: true, cancelable: true }) as unknown as KeyboardEvent;
  at.dispatchEvent(e);
  return e;
}

test("\"Open in window\" is a labelled button in the palette's Memory title row, reachable by Tab; without an opener (the Memory window's own page) there is none", async () => {
  const { q, openMemoryRow } = setup(history(6, NOW), { openWindow: () => {} });
  openMemoryRow();
  await settle();
  const btn = q<HTMLButtonElement>(".pl-mem-head .pl-mem-window");
  expect(btn.tagName).toBe("BUTTON");
  expect(btn.type).toBe("button");
  expect(btn.tabIndex).toBeGreaterThanOrEqual(0);
  expect(btn.textContent).toBe("Open in window⌘O");
  expect(btn.querySelector(".ds-keys")?.getAttribute("aria-hidden")).toBe("true");
  expect(btn.getAttribute("aria-keyshortcuts")).toBe("Meta+O Control+O");
  mem?.close();
  host?.remove();
  const plain = setup();
  plain.openMemoryRow();
  expect(plain.p.root.querySelector(".pl-mem-window")).toBeNull();
  const windowPage = readFileSync(join(import.meta.dir, "..", "..", "memory.html"), "utf8")
    + readFileSync(join(import.meta.dir, "..", "memory.ts"), "utf8");
  expect(windowPage).not.toContain("pl-mem-window");
  expect(windowPage).not.toContain("createPaletteMemory");
});

test.each([["CommandOrControl+O", "Control+O"], ["Control+O", "Meta+O"]])("a shortcut of the person, %s, is not named as the way to open the window", async (taken, free) => {
  const { q, openMemoryRow } = setup(history(6, NOW), { openWindow: () => {}, taken: [taken] });
  openMemoryRow();
  await settle();
  const btn = q<HTMLButtonElement>(".pl-mem-window");
  expect([btn.textContent, btn.title.includes("⌘O"), btn.getAttribute("aria-keyshortcuts")]).toEqual([free === "Meta+O" ? "Open in window⌘O" : "Open in window", free === "Meta+O", free]);
});

test("the button opens the Memory window once, and the palette leaves Memory through its one exit: commands, the field focused, no poll, no keys", async () => {
  let opened = 0;
  const { p, q, timer, openMemoryRow } = setup(history(6, NOW), { openWindow: () => { opened++; } });
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  expect(timer.running.size).toBe(1);
  q<HTMLButtonElement>(".pl-mem-window").click();
  expect(opened).toBe(1);
  expect(p.view()).toBe("root");
  expect(document.activeElement).toBe(p.input);
  expect(timer.running.size).toBe(0);
  expect(mem?.view()).toBe("home");
  cmdO(document.body);
  expect(opened).toBe(1);
});

test("⌘O and Ctrl+O in Memory open the Memory window once each and leave Memory; outside Memory they do nothing", async () => {
  let opened = 0;
  const { p, openMemoryRow } = setup(history(6, NOW), { openWindow: () => { opened++; } });
  await settle();
  expect(cmdO(document.body).defaultPrevented).toBe(false);
  expect(p.handleKey({ key: "o", metaKey: true })).toBe(false);
  expect(opened).toBe(0);
  openMemoryRow();
  const e = cmdO();
  expect(e.defaultPrevented).toBe(true);
  expect(opened).toBe(1);
  expect(p.view()).toBe("root");
  expect(document.activeElement).toBe(p.input);
  openMemoryRow();
  cmdO(document.body, "ctrlKey");
  expect(opened).toBe(2);
  expect(p.view()).toBe("root");
  openMemoryRow();
  p.hidden();
  cmdO(document.body);
  expect(opened).toBe(2);
  expect(p.view()).toBe("memory");
});

test("an open Forget question is never confirmed by opening the window: it closes unconfirmed, as on any way out of Memory", async () => {
  let opened = 0;
  const { p, q, openMemoryRow, daemonAsked } = setup(history(6, NOW), { openWindow: () => { opened++; } });
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  const armed = factRow(q, "Prefers tea").querySelector<HTMLButtonElement>(".act-forget")!;
  armed.click();
  expect(p.asking()).toBe(true);
  cmdO(armed);
  await settle();
  expect(opened).toBe(1);
  expect(p.view()).toBe("root");
  expect(p.asking()).toBe(false);
  expect(daemonAsked.posts).toEqual([]);
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  factRow(q, "Prefers tea").querySelector<HTMLButtonElement>(".act-forget")!.click();
  expect(p.asking()).toBe(true);
  q<HTMLButtonElement>(".pl-mem-window").click();
  await settle();
  expect(opened).toBe(2);
  expect(p.asking()).toBe(false);
  expect(daemonAsked.posts).toEqual([]);
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  expect(factRow(q, "Prefers tea").querySelector(".act-forget")!.textContent).toBe("Forget fact");
});

test("⌘O while a fact's editor has the keys is the editor's, not a way out of Memory", async () => {
  let opened = 0;
  const { p, q, openMemoryRow } = setup(history(6, NOW), { openWindow: () => { opened++; } });
  openMemoryRow();
  q(".mem-section[data-section='facts']").click();
  await settle();
  factRow(q, "Lives in Kyiv").querySelector<HTMLButtonElement>(".act-edit")!.click();
  const editor = q<HTMLTextAreaElement>(".mem-facts textarea");
  cmdO(editor);
  expect(opened).toBe(0);
  expect(p.view()).toBe("memory");
});

test("⌘, opens Settings from Memory's home, from Right now and from a fact's editor, once each; after Memory is left it is not Memory's key", async () => {
  let opened = 0;
  const { p, q, openMemoryRow } = setup(history(6, NOW), { openSettings: () => { opened++; } });
  const comma = (at: EventTarget = document.activeElement ?? document.body, mod: "metaKey" | "ctrlKey" = "metaKey"): KeyboardEvent => {
    const e = new window.KeyboardEvent("keydown", { key: ",", [mod]: true, bubbles: true, cancelable: true }) as unknown as KeyboardEvent;
    at.dispatchEvent(e);
    return e;
  };
  openMemoryRow();
  expect(comma().defaultPrevented).toBe(true);
  expect(opened).toBe(1);
  q(".mem-section[data-section='now']").click();
  await settle();
  comma();
  expect(opened).toBe(2);
  q<HTMLButtonElement>(".pl-mem-back").click();
  q(".mem-section[data-section='facts']").click();
  await settle();
  factRow(q, "Lives in Kyiv").querySelector<HTMLButtonElement>(".act-edit")!.click();
  comma(q<HTMLTextAreaElement>(".mem-facts textarea"), "ctrlKey");
  expect(opened).toBe(3);
  p.hidden();
  expect(comma(document.body).defaultPrevented).toBe(false);
  expect(opened).toBe(3);
});
