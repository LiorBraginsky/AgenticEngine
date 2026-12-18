/**
 * The Memory window: home is a list of sections; History is the one conversation (latest at the
 * bottom, date and time on each message, a forgotten one as a placeholder); Facts lists what
 * Engine knows with Edit and Forget; Esc or Back returns home. The open section follows the
 * banner's liveness: cleared when the daemon goes down, re-fetched when it is back, no re-fetch
 * on a repeated poll. happy-dom via test-setup/dom-preload; a fake daemon behind fetchFn.
 */
import { afterEach, expect, test } from "bun:test";
import { createMemoryController, type MemoryController, type MemoryControllerEls } from "./controller.js";
import { fakeConversation, history, type FakeConversation } from "../conversation/fake-daemon.test-util.js";
import type { DistilledFactView } from "./types.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const made: HTMLElement[] = [];
afterEach(() => { for (const e of made.splice(0)) e.remove(); });

function host(tag: keyof HTMLElementTagNameMap = "div"): HTMLElement {
  const d = document.createElement(tag);
  document.body.appendChild(d);
  made.push(d);
  return d;
}
function makeEls(): MemoryControllerEls {
  return { title: host("h1"), back: host("button"), home: host("section"), history: host("section"), facts: host("section") };
}

interface Daemon {
  conv: FakeConversation;
  facts: DistilledFactView[];
  down: boolean;
  posts: { url: string; body: unknown }[];
  gets: string[];
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
}
function fact(id: string, text: string, over: Partial<DistilledFactView> = {}): DistilledFactView {
  return { id, fact: text, provenance: "thread:6f1c2d3e-aaaa-bbbb-cccc-000000000001", scope: "global", expiry: null, confidence: 1, authored_by: "machine", ...over };
}
function daemon(messages = history(70, NOW), facts: DistilledFactView[] = [fact("F1", "Prefers tea"), fact("F2", "Lives in Kyiv")]): Daemon {
  const d: Daemon = {
    conv: fakeConversation(messages),
    facts,
    down: false,
    posts: [],
    gets: [],
    fetchFn: (url, init) => {
      if (d.down) return Promise.reject(new Error("connection refused"));
      const u = new URL(url);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { fact_id?: string; replacement?: string };
        d.posts.push({ url: u.pathname, body });
        if (u.pathname === "/memory/forget") d.facts = d.facts.filter((f) => f.id !== body.fact_id);
        if (u.pathname === "/memory/edit") d.facts = d.facts.map((f) => (f.id === body.fact_id ? { ...f, fact: body.replacement ?? "", authored_by: "human" } : f));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      d.gets.push(u.pathname + u.search);
      const reply = u.pathname === "/memory/facts"
        ? { facts: d.facts }
        : d.conv.page(u.searchParams.get("before") ?? undefined, Number(u.searchParams.get("limit") ?? "30"));
      return Promise.resolve(new Response(JSON.stringify(reply), { status: 200 }));
    },
  };
  return d;
}

const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };

function make(d: Daemon): { c: MemoryController; els: MemoryControllerEls; keys: HTMLElement } {
  const els = makeEls();
  const keys = host();
  const c = createMemoryController({
    api: { fetchFn: d.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK" },
    els,
    keys,
    now: () => NOW,
  });
  c.start();
  return { c, els, keys };
}
const esc = (keys: HTMLElement): void => { keys.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })); };
const section = (els: MemoryControllerEls, id: string): HTMLElement => els.home.querySelector<HTMLElement>(`[data-section="${id}"]`)!;

test("home is exactly the section list: History and Facts, each with one quiet line; no threads", async () => {
  const d = daemon();
  const { c, els } = make(d);
  await settle();
  expect(c.view()).toBe("home");
  expect(els.title.textContent).toBe("Memory");
  expect(els.back.hidden).toBe(true);
  const rows = [...els.home.querySelectorAll<HTMLElement>(".mem-section")];
  expect(rows.map((r) => r.dataset.section)).toEqual(["history", "facts"]);
  expect(rows.map((r) => r.querySelector(".mem-section-title")?.textContent)).toEqual(["History", "Facts"]);
  expect(rows.every((r) => (r.querySelector(".mem-section-sub")?.textContent ?? "").length > 0)).toBe(true);
  expect(els.history.hidden && els.facts.hidden).toBe(true);
  expect(document.body.textContent).not.toMatch(/thread|[0-9a-f]{8}-[0-9a-f]{4}/i);
  expect(d.gets).toEqual([]); // nothing is fetched until a section opens
});

test("History opens on the latest messages, with date and time; user and Engine distinct; forgotten is a placeholder", async () => {
  const msgs = history(70, NOW);
  msgs[68] = { ...msgs[68]!, content: "[forgotten]" };
  msgs[0] = { ...msgs[0]!, created_at: NOW - 3 * 86_400_000 };
  const d = daemon(msgs);
  const { c, els } = make(d);
  section(els, "history").click();
  await settle();
  expect(c.view()).toBe("history");
  expect(els.title.textContent).toBe("History");
  expect(els.back.hidden).toBe(false);
  expect(els.home.hidden).toBe(true);
  const rows = [...els.history.querySelectorAll<HTMLElement>(".feed-row")];
  expect(rows).toHaveLength(30);
  expect(rows.at(-1)!.querySelector(".turn")!.textContent).toBe("message 69");
  expect(rows.at(-1)!.classList.contains("feed-engine")).toBe(true);
  expect(rows.at(-4)!.classList.contains("feed-user")).toBe(true);
  expect(rows.at(-4)!.querySelector(".turn")!.classList.contains("turn-user")).toBe(true);
  expect(rows.at(-2)!.querySelector(".feed-forgotten")?.textContent).toBe("Forgotten message");
  expect(els.history.textContent).not.toContain("[forgotten]");
  expect(els.history.textContent).not.toMatch(/turn \d/);
  expect(rows.every((r) => /\d\d:\d\d/.test(r.querySelector(".feed-time")?.textContent ?? ""))).toBe(true);
  // Older on scroll up, down to the first message, which carries its date.
  for (let i = 0; i < 3; i++) {
    els.history.scrollTop = 0;
    els.history.dispatchEvent(new window.Event("scroll") as unknown as Event);
    await settle();
  }
  const all = [...els.history.querySelectorAll<HTMLElement>(".feed-row")];
  expect(all).toHaveLength(70);
  expect(all[0]!.querySelector(".feed-time")!.textContent).toMatch(/Dec/);
  expect(els.history.querySelector(".feed-start")).not.toBeNull();
});

test("Esc and Back return from a section to the list", async () => {
  const d = daemon();
  const { c, els, keys } = make(d);
  section(els, "facts").click();
  await settle();
  esc(keys);
  expect(c.view()).toBe("home");
  expect(els.facts.hidden).toBe(true);
  expect(els.home.hidden).toBe(false);
  expect(els.title.textContent).toBe("Memory");
  section(els, "history").click();
  await settle();
  els.back.click();
  expect(c.view()).toBe("home");
  esc(keys); // at home Esc does nothing
  expect(c.view()).toBe("home");
});

test("Facts lists every fact; Edit and Forget send the same requests as before and show the result", async () => {
  const d = daemon();
  const { els } = make(d);
  section(els, "facts").click();
  await settle();
  expect([...els.facts.querySelectorAll(".fact-text")].map((e) => e.textContent)).toEqual(["Prefers tea", "Lives in Kyiv"]);
  expect(els.facts.textContent).not.toMatch(/thread:|6f1c2d3e/); // no provenance ids on screen

  els.facts.querySelector<HTMLButtonElement>(".act-edit")!.click();
  els.facts.querySelector("textarea")!.value = "Prefers green tea";
  els.facts.querySelector<HTMLButtonElement>(".act-save")!.click();
  await settle();
  expect(d.posts[0]).toEqual({ url: "/memory/edit", body: { target_type: "fact", fact_id: "F1", replacement: "Prefers green tea", reason: "hatch-fact-edit" } });
  expect(els.facts.querySelector(".fact-text")!.textContent).toContain("Prefers green tea");
  expect(els.facts.querySelector(".human-badge")).not.toBeNull();
  expect(els.facts.querySelector("textarea")).toBeNull();

  const forget = els.facts.querySelectorAll<HTMLButtonElement>(".act-forget")[1]!;
  forget.click(); // arm
  forget.click(); // confirm
  await settle();
  expect(d.posts[1]).toEqual({ url: "/memory/forget", body: { target_type: "fact", fact_id: "F2", reason: "hatch-forget" } });
  expect([...els.facts.querySelectorAll(".fact-text")]).toHaveLength(1);
});

test("Facts with none: an honest empty state", async () => {
  const d = daemon(history(2, NOW), []);
  const { els } = make(d);
  section(els, "facts").click();
  await settle();
  expect(els.facts.textContent).toBe("Engine does not know any facts about you yet.");
});

test("a failed write is never shown as done: DOWN, then the next 'connected' poll recovers", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  section(els, "facts").click();
  await settle();
  const forget = els.facts.querySelector<HTMLButtonElement>(".act-forget")!;
  forget.click();
  d.down = true;
  forget.click();
  await settle();
  expect(els.facts.textContent).toContain("Daemon unreachable");
  d.down = false;
  c.onLivenessState("connected");
  await settle();
  expect(els.facts.querySelectorAll(".fact-row")).toHaveLength(2);
});

test("liveness: down clears the open section, up re-fetches it, a repeated poll fetches nothing", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  section(els, "history").click();
  await settle();
  const gets = d.gets.length;
  c.onLivenessState("connected");
  c.onLivenessState("connected");
  await settle();
  expect(d.gets.length).toBe(gets);
  d.down = true;
  c.onLivenessState("unreachable");
  expect(els.history.textContent).toContain("Daemon unreachable");
  expect(els.history.querySelector(".feed-row")).toBeNull();
  c.onShown(); // while down the poll owns the view: no fetch
  await settle();
  expect(d.gets.length).toBe(gets);
  d.down = false;
  c.onLivenessState("connected");
  await settle();
  expect(els.history.querySelectorAll(".feed-row")).toHaveLength(30);
  c.onLivenessState("unauthorized");
  expect(els.history.textContent).toContain("Token rejected");
});

test("shown again on History: nothing new keeps the same rows and place; a new message appears", async () => {
  const d = daemon();
  const { c, els } = make(d);
  section(els, "history").click();
  await settle();
  const first = els.history.firstElementChild;
  els.history.scrollTop = 7;
  c.onShown();
  await settle();
  expect(els.history.firstElementChild).toBe(first);
  expect(els.history.scrollTop).toBe(7);
  d.conv.all.push({ id: "new", role: "assistant", content: "fresh answer", created_at: NOW + 1000 });
  c.onShown();
  await settle();
  expect(els.history.querySelector('[data-key="new"] .turn')?.textContent).toBe("fresh answer");
});

test("shown again on Facts: re-fetched, but not while the user is editing a fact", async () => {
  const d = daemon();
  const { c, els } = make(d);
  section(els, "facts").click();
  await settle();
  d.facts.push(fact("F3", "Has a cat"));
  c.onShown();
  await settle();
  expect(els.facts.querySelectorAll(".fact-row")).toHaveLength(3);
  els.facts.querySelector<HTMLButtonElement>(".act-edit")!.click();
  const gets = d.gets.length;
  c.onShown();
  await settle();
  expect(d.gets.length).toBe(gets);
  expect(els.facts.querySelector("textarea")).not.toBeNull();
});
