import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryController, type MemoryController, type MemoryControllerEls } from "./controller.js";
import { fakeConversation, history, type FakeConversation } from "../conversation/fake-daemon.test-util.js";
import type { NowReply } from "@agentic/contracts";
import { NOW_EMPTY, NOW_OFF } from "./now-view.js";
import type { DistilledFactView } from "./types.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const made: HTMLElement[] = [];
beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => { for (const e of made.splice(0)) e.remove(); });

function host(tag: keyof HTMLElementTagNameMap = "div"): HTMLElement {
  const d = document.createElement(tag);
  document.body.appendChild(d);
  made.push(d);
  return d;
}
function makeEls(): MemoryControllerEls {
  return { title: host("h1"), back: host("button"), home: host("section"), now: host("section"), history: host("section"), facts: host("section"), rules: host("section") };
}

interface Daemon {
  conv: FakeConversation;
  facts: DistilledFactView[];
  now: NowReply;
  down: boolean;
  posts: { url: string; body: unknown }[];
  gets: string[];
  rules: string[];
  postStatus?: number;
  hold(): void;
  release(): void;
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
}
function fact(id: string, text: string, over: Partial<DistilledFactView> = {}): DistilledFactView {
  return { id, fact: text, provenance: "thread:6f1c2d3e-aaaa-bbbb-cccc-000000000001", scope: "global", expiry: null, confidence: 1, authored_by: "machine", ...over };
}
function daemon(messages = history(70, NOW), facts: DistilledFactView[] = [fact("F1", "Prefers tea"), fact("F2", "Lives in Kyiv")]): Daemon {
  let held: (() => void)[] | undefined;
  const d: Daemon = {
    hold() { held = []; },
    release() { const q = held ?? []; held = undefined; for (const f of q) f(); },
    conv: fakeConversation(messages),
    facts,
    now: { on: true, lines: [] },
    down: false,
    posts: [],
    gets: [],
    rules: ["Always include prices.", "Answer in two sentences."],
    fetchFn: (url, init) => {
      if (d.down) return Promise.reject(new Error("connection refused"));
      const u = new URL(url);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { fact_id?: string; replacement?: string; line_id?: string };
        d.posts.push({ url: u.pathname, body });
        if (u.pathname === "/settings/rules/edit") {
          const { rule, text } = body as { rule?: string; text?: string | null };
          d.rules = d.rules.flatMap((r) => (r !== rule ? [r] : typeof text === "string" ? [text] : []));
          return Promise.resolve(Response.json({ rules: d.rules, unused: 0, notices: [] }));
        }
        if (d.postStatus !== undefined) return Promise.resolve(new Response(null, { status: d.postStatus }));
        if (u.pathname === "/memory/now/remove") d.now = { ...d.now, lines: d.now.lines.filter((l) => l.id !== body.line_id) };
        if (u.pathname === "/memory/forget") d.facts = d.facts.filter((f) => f.id !== body.fact_id);
        if (u.pathname === "/memory/edit") d.facts = d.facts.map((f) => (f.id === body.fact_id ? { ...f, fact: body.replacement ?? "", authored_by: "human" } : f));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      d.gets.push(u.pathname + u.search);
      const answer = (): Response => {
        const reply = u.pathname === "/memory/facts"
          ? { facts: d.facts }
          : u.pathname === "/memory/now" ? d.now
          : u.pathname === "/settings/rules" ? { rules: d.rules, unused: 0, notices: [] }
          : d.conv.page(u.searchParams.get("before") ?? undefined, Number(u.searchParams.get("limit") ?? "30"));
        return new Response(JSON.stringify(reply), { status: 200 });
      };
      if (held === undefined) return Promise.resolve(answer());
      const queue = held;
      return new Promise((resolve) => queue.push(() => resolve(answer())));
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

test("home is exactly the section list: Right now, History, Facts and Rules, each with one quiet line; no threads", async () => {
  const d = daemon();
  const { c, els } = make(d);
  await settle();
  expect(c.view()).toBe("home");
  expect(els.title.textContent).toBe("Memory");
  expect(els.back.hidden).toBe(true);
  const rows = [...els.home.querySelectorAll<HTMLElement>(".mem-section")];
  expect(rows.map((r) => r.dataset.section)).toEqual(["now", "history", "facts", "rules"]);
  expect(rows.map((r) => r.querySelector(".mem-section-title")?.textContent)).toEqual(["Right now", "History", "Facts", "Rules"]);
  expect(rows.every((r) => (r.querySelector(".mem-section-sub")?.textContent ?? "").length > 0)).toBe(true);
  expect(els.now.hidden && els.history.hidden && els.facts.hidden && els.rules.hidden).toBe(true);
  expect(document.body.textContent).not.toMatch(/thread|[0-9a-f]{8}-[0-9a-f]{4}/i);
  expect(d.gets).toEqual([]);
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
  expect(rows.every((r) => /\d:\d\d/.test(r.querySelector(".feed-time")?.textContent ?? ""))).toBe(true);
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
  esc(keys);
  expect(c.view()).toBe("home");
});

test("Facts lists every fact; Edit and Forget send the same requests as before and show the result", async () => {
  const d = daemon();
  const { els } = make(d);
  section(els, "facts").click();
  await settle();
  expect([...els.facts.querySelectorAll(".fact-text")].map((e) => e.textContent)).toEqual(["Prefers tea", "Lives in Kyiv"]);
  expect(els.facts.textContent).not.toMatch(/thread:|6f1c2d3e/);

  els.facts.querySelector<HTMLButtonElement>(".act-edit")!.click();
  els.facts.querySelector("textarea")!.value = "Prefers green tea";
  els.facts.querySelector<HTMLButtonElement>(".act-save")!.click();
  await settle();
  expect(d.posts[0]).toEqual({ url: "/memory/edit", body: { target_type: "fact", fact_id: "F1", replacement: "Prefers green tea", reason: "hatch-fact-edit" } });
  expect(els.facts.querySelector(".fact-text")!.textContent).toContain("Prefers green tea");
  expect(els.facts.querySelector(".human-badge")).not.toBeNull();
  expect(els.facts.querySelector("textarea")).toBeNull();

  const forget = els.facts.querySelectorAll<HTMLButtonElement>(".act-forget")[1]!;
  forget.click();
  forget.click();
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
  c.onShown();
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

test("race: History's first load lands after the daemon went down: the down state stays", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  d.hold();
  section(els, "history").click();
  await settle();
  c.onLivenessState("unreachable");
  d.release();
  await settle();
  expect(els.history.textContent).toContain("Daemon unreachable");
  expect(els.history.querySelector(".feed-row")).toBeNull();
  c.onLivenessState("connected");
  await settle();
  expect(els.history.querySelectorAll(".feed-row")).toHaveLength(30);
});

test("race: a quiet History re-fetch with something new lands after a down transition: the down state stays", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  section(els, "history").click();
  await settle();
  d.conv.all.push({ id: "late", role: "assistant", content: "late answer", created_at: NOW + 1000 });
  d.hold();
  c.onShown();
  await settle();
  c.onLivenessState("unauthorized");
  d.release();
  await settle();
  expect(els.history.textContent).toContain("Token rejected");
  expect(els.history.querySelector(".feed-row")).toBeNull();
});

test("race: a Facts load that lands after the daemon went down does not paint over it", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  d.hold();
  section(els, "facts").click();
  await settle();
  c.onLivenessState("unreachable");
  d.release();
  await settle();
  expect(els.facts.textContent).toContain("Daemon unreachable");
  expect(els.facts.querySelector(".fact-row")).toBeNull();
});

test("Facts: a down transition clears the list to the banner's state", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  section(els, "facts").click();
  await settle();
  expect(els.facts.querySelectorAll(".fact-row")).toHaveLength(2);
  c.onLivenessState("unreachable");
  expect(els.facts.textContent).toBe("Daemon unreachable — is the engine running?");
  expect(els.facts.querySelector(".fact-row")).toBeNull();
});

test("Facts: an editor opened while a quiet re-fetch is out is not wiped when the answer lands", async () => {
  const d = daemon();
  const { c, els } = make(d);
  section(els, "facts").click();
  await settle();
  d.hold();
  c.onShown();
  els.facts.querySelector<HTMLButtonElement>(".act-edit")!.click();
  els.facts.querySelector("textarea")!.value = "half typed";
  d.release();
  await settle();
  expect(els.facts.querySelector("textarea")?.value).toBe("half typed");
});

test("Facts writes: unauthorized locks (then recovers on 'connected'), bad_request is rejected, stale re-fetches", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  section(els, "facts").click();
  await settle();
  const forgetFirst = (): void => {
    const b = els.facts.querySelector<HTMLButtonElement>(".act-forget")!;
    b.click();
    b.click();
  };
  d.postStatus = 401;
  forgetFirst();
  await settle();
  expect(els.facts.textContent).toContain("Token rejected");
  expect(els.facts.querySelector(".fact-row")).toBeNull();
  d.postStatus = undefined;
  c.onLivenessState("connected");
  await settle();
  expect(els.facts.querySelectorAll(".fact-row")).toHaveLength(2);

  d.postStatus = 400;
  forgetFirst();
  await settle();
  expect([...els.facts.querySelectorAll(".fact-row")].map((r) => r.querySelector('[role="status"]')?.textContent)).toStrictEqual(["Engine did not forget this. It is still in the list.", undefined]);

  c.home();
  section(els, "facts").click();
  await settle();
  d.postStatus = 404;
  d.facts = d.facts.slice(1);
  const gets = d.gets.length;
  forgetFirst();
  await settle();
  expect(d.gets.length).toBe(gets + 1);
  expect([...els.facts.querySelectorAll(".fact-text")].map((e) => e.textContent)).toEqual(["Lives in Kyiv"]);
});

test("History: unauthorized, then connected: the conversation comes back", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  section(els, "history").click();
  await settle();
  c.onLivenessState("unauthorized");
  expect(els.history.textContent).toContain("Token rejected");
  c.onLivenessState("connected");
  await settle();
  expect(els.history.querySelectorAll(".feed-row")).toHaveLength(30);
});

test("keyboard: entering a section focuses Back; Back by click returns focus to the row; History scrolls by keyboard", async () => {
  const d = daemon();
  const { els } = make(d);
  expect(els.history.tabIndex).toBe(0);
  expect(els.history.getAttribute("aria-label")).toBe("Conversation history");
  section(els, "facts").click();
  await settle();
  expect(document.activeElement).toBe(els.back);
  els.back.click();
  expect(document.activeElement).toBe(section(els, "facts"));
  section(els, "history").click();
  await settle();
  expect(document.activeElement).toBe(els.back);
  els.back.click();
  expect(document.activeElement).toBe(section(els, "history"));
});

test("only a fact can be deleted: History offers nothing beside a message, Facts offers Forget", async () => {
  const { c, els } = make(daemon());
  c.open("history");
  await settle();
  expect(els.history.querySelectorAll(".feed-row").length).toBeGreaterThan(0);
  expect(els.history.querySelector("button")).toBeNull();
  c.open("facts");
  await settle();
  expect(els.facts.querySelectorAll(".act-forget")).toHaveLength(2);
});

test("History: a reply's memory line opens; Undo forgets the fact once; a fact opens in Facts, marked and focused", async () => {
  const CITY = "33333333-3333-4333-8333-333333333333";
  const msgs = history(4, NOW);
  msgs[3] = { ...msgs[3]!, actions: [{ kind: "recalled", text: "Prefers tea", fact_id: "11111111-1111-4111-8111-111111111111" }, { kind: "remembered", text: "Lives in Kyiv", fact_id: CITY }] };
  const d = daemon(msgs, [fact("11111111-1111-4111-8111-111111111111", "Prefers tea"), fact(CITY, "Lives in Kyiv")]);
  const { c, els } = make(d);
  c.open("history");
  await settle();
  const line = els.history.querySelector<HTMLButtonElement>(".feed-acts-toggle")!;
  expect(line.textContent).toBe("Recalled 1 fact · Remembered 1 fact");
  line.click();
  els.history.querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
  await settle();
  expect(d.posts).toEqual([{ url: "/memory/forget", body: { target_type: "fact", fact_id: CITY, reason: "hatch-forget" } }]);
  expect([...els.history.querySelectorAll(".feed-act")].map((li) => li.textContent)).toEqual(["Prefers tea", "Lives in Kyiv (undone)"]);
  els.history.querySelector<HTMLButtonElement>(".feed-act-fact")!.click();
  await settle();
  expect(c.view()).toBe("facts");
  const opened = els.facts.querySelector<HTMLElement>(".fact-row.fact-opened")!;
  expect(opened.querySelector(".fact-text")?.textContent).toBe("Prefers tea");
  expect(document.activeElement).toBe(opened);
});

test("hosted in a window (no onExit): home has no Back and Esc there does nothing; hosted with onExit: Back shows at home, and Back or Esc there leaves", async () => {
  const d = daemon();
  const { c, els, keys } = make(d);
  expect(els.back.hidden).toBe(true);
  esc(keys);
  expect(c.view()).toBe("home");

  const exits: string[] = [];
  const views: string[] = [];
  const els2 = makeEls();
  const keys2 = host();
  const c2 = createMemoryController({
    api: { fetchFn: d.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK" },
    els: els2,
    keys: keys2,
    now: () => NOW,
    onExit: () => exits.push("exit"),
    onView: (v) => views.push(v),
  });
  c2.start();
  expect(els2.back.hidden).toBe(false);
  c2.open("facts");
  await settle();
  esc(keys2);
  expect(c2.view()).toBe("home");
  expect(exits).toEqual([]);
  esc(keys2);
  els2.back.click();
  expect(exits).toEqual(["exit", "exit"]);
  expect(views).toEqual(["home", "facts", "home"]);
  c2.openFact("F2");
  await settle();
  expect(c2.view()).toBe("facts");
  expect(els2.facts.querySelector(".fact-opened .fact-text")?.textContent).toBe("Lives in Kyiv");
  c2.openFact("F-gone");
  await settle();
  expect(els2.facts.querySelector(".fact-opened")).toBeNull();
  expect(els2.facts.querySelector('[role="status"]')?.textContent).toBe("That fact was changed or deleted later.");
  expect(els2.facts.querySelectorAll(".fact-row")).toHaveLength(2);
});

test("the window page hosts the same views, scoped: memory.html's shell is a .mem-root and memory.css takes the scoped views", () => {
  const html = readFileSync(join(import.meta.dir, "..", "..", "memory.html"), "utf8");
  expect(html).toMatch(/<main id="memory-shell" class="mem-shell mem-root">/);
  expect(readFileSync(join(import.meta.dir, "memory.css"), "utf8")).toContain('@import "./memory-view.css";');
});

test("a Facts redraw that removes the focused control puts the focus on the row in its place, else Back (the window too)", async () => {
  const d = daemon();
  const { c, els, keys } = make(d);
  section(els, "facts").click();
  await settle();
  const forget = els.facts.querySelector<HTMLButtonElement>(".act-forget")!;
  forget.focus();
  forget.click();
  expect(c.asking()).toBe(true);
  forget.click();
  await settle();
  expect([...els.facts.querySelectorAll(".fact-text")].map((e) => e.textContent)).toEqual(["Lives in Kyiv"]);
  expect(document.activeElement).toBe(els.facts.querySelector(".act-edit"));
  els.facts.querySelector<HTMLButtonElement>(".act-edit")!.click();
  const save = els.facts.querySelector<HTMLButtonElement>(".act-save")!;
  save.focus();
  save.click();
  await settle();
  expect(document.activeElement).toBe(els.facts.querySelector(".act-edit"));
  els.facts.querySelector<HTMLButtonElement>(".act-forget")!.focus();
  c.onShown();
  await settle();
  expect(document.activeElement).toBe(els.facts.querySelector(".act-edit"));
  const last = els.facts.querySelector<HTMLButtonElement>(".act-forget")!;
  last.click();
  last.click();
  await settle();
  expect(document.activeElement).toBe(els.back);
  esc(keys);
  expect(c.view()).toBe("home");
});

test("dropQuestions closes an armed fact Forget unsent", async () => {
  const d = daemon();
  const { c, els } = make(d);
  section(els, "facts").click();
  await settle();
  const forget = els.facts.querySelector<HTMLButtonElement>(".act-forget")!;
  forget.click();
  c.dropQuestions();
  expect(c.asking()).toBe(false);
  expect(forget.textContent).toBe("Forget fact");
  forget.click();
  expect(d.posts).toEqual([]);
  expect(c.asking()).toBe(true);
  c.home();
  expect(c.asking()).toBe(false);
  expect(d.posts).toEqual([]);
});

test("Facts: an edit that Engine refuses keeps the list and the typed text, says so in the row, and can be saved again", async () => {
  const d = daemon();
  const { els } = make(d);
  section(els, "facts").click();
  await settle();
  const row = els.facts.querySelector<HTMLElement>('[data-fact-id="F1"]')!;
  row.querySelector<HTMLButtonElement>(".act-edit")!.click();
  const ta = row.querySelector("textarea")!;
  ta.value = "Prefers green tea";
  d.postStatus = 413;
  row.querySelector<HTMLButtonElement>(".act-save")!.click();
  await settle();
  expect(els.facts.querySelectorAll(".fact-row")).toHaveLength(2);
  expect(row.isConnected).toBe(true);
  expect(ta.value).toBe("Prefers green tea");
  expect(row.querySelector('[role="status"]')?.textContent).toBe("Engine did not save this. Change the text and try again.");
  d.postStatus = undefined;
  row.querySelector<HTMLButtonElement>(".act-save")!.click();
  await settle();
  expect([...els.facts.querySelectorAll(".fact-text")].map((e) => e.firstChild?.textContent)).toEqual(["Prefers green tea", "Lives in Kyiv"]);
});

const LINE_IDS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"] as const;
const page = (): NowReply => ({
  on: true,
  lines: [
    { id: LINE_IDS[0], section: "topic", text: "Trip to Lisbon", day: "2026-12-16" },
    { id: LINE_IDS[1], section: "decided", text: "<b>No car</b>", day: "2026-12-17" },
    { id: LINE_IDS[2], section: "decided", text: "Flat in Estrela", day: "2026-12-17" },
  ],
});
const labels = (els: MemoryControllerEls): (string | null)[] => [...els.now.querySelectorAll(".ds-row-label")].map((l) => l.textContent);

test("Right now shows the page by section with its days, as plain text, and a line is deleted after a second click", async () => {
  const d = daemon();
  d.now = page();
  const { c, els } = make(d);
  section(els, "now").click();
  await settle();
  expect(els.title.textContent).toBe("Right now");
  expect([...els.now.querySelectorAll(".ds-group-title")].map((t) => t.textContent)).toStrictEqual(["Working on", "Decided"]);
  expect(labels(els)).toStrictEqual(["Trip to Lisbon", "<b>No car</b>", "Flat in Estrela"]);
  expect(els.now.querySelector("b")).toBeNull();
  expect(els.now.querySelector(".ds-row-sub")!.textContent).toMatch(/16/);

  const remove = els.now.querySelectorAll<HTMLButtonElement>(".act-forget")[1]!;
  remove.focus();
  remove.click();
  expect(remove.textContent).toBe("Delete this line?");
  expect(c.asking()).toBe(true);
  expect(d.posts).toHaveLength(0);
  c.onShown();
  await settle();
  expect(c.asking()).toBe(true);
  c.dropQuestions();
  expect(remove.textContent).toBe("Delete");
  remove.click();
  remove.click();
  await settle();
  expect(d.posts).toStrictEqual([{ url: "/memory/now/remove", body: { line_id: LINE_IDS[1], text: "<b>No car</b>" } }]);
  expect(labels(els)).toStrictEqual(["Trip to Lisbon", "Flat in Estrela"]);
  expect(document.activeElement).toBe(els.now.querySelectorAll(".act-forget")[1]!);
});

test("Right now says why it is empty: nothing yet, or summaries are off", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.open("now");
  await settle();
  expect(els.now.textContent).toBe(NOW_EMPTY);
  d.now = { on: false, lines: [] };
  c.onShown();
  await settle();
  expect(els.now.textContent).toBe(NOW_OFF);
});

test("Right now follows the connection: a refused or lost engine replaces the page, and it comes back", async () => {
  const d = daemon();
  d.now = page();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  c.open("now");
  await settle();
  c.onLivenessState("unreachable");
  expect(els.now.textContent).toContain("Daemon unreachable");
  c.onLivenessState("connected");
  await settle();
  expect(labels(els)).toHaveLength(3);
  d.postStatus = 401;
  const remove = els.now.querySelector<HTMLButtonElement>(".act-forget")!;
  remove.click();
  remove.click();
  await settle();
  expect(els.now.textContent).toContain("Token rejected");
});

test("showing the window while a deleted line is still being reloaded does not leave it on screen", async () => {
  const d = daemon();
  d.now = page();
  const { c, els } = make(d);
  c.open("now");
  await settle();
  const remove = els.now.querySelector<HTMLButtonElement>(".act-forget")!;
  remove.click();
  d.hold();
  remove.click();
  await settle();
  c.onShown();
  d.release();
  await settle();
  expect(labels(els)).toStrictEqual(["<b>No car</b>", "Flat in Estrela"]);
  expect(c.asking()).toBe(false);
});

test("a quiet refresh keeps focus on the same line when a new one comes above it", async () => {
  const d = daemon();
  d.now = page();
  const { c, els } = make(d);
  c.open("now");
  await settle();
  const focusedText = (): string | null | undefined => document.activeElement?.closest("[data-line-id]")?.querySelector(".ds-row-label")?.textContent;
  els.now.querySelectorAll<HTMLButtonElement>(".act-forget")[1]!.focus();
  d.now.lines.splice(1, 0, { id: "44444444-4444-4444-8444-444444444444", section: "topic", text: "Hotels", day: "2026-12-18" });
  c.onShown();
  await settle();
  expect(labels(els)).toHaveLength(4);
  expect(focusedText()).toBe("<b>No car</b>");
});

test("finishing one delete keeps the focus and the open question on another line", async () => {
  const d = daemon();
  d.now = page();
  const { c, els } = make(d);
  c.open("now");
  await settle();
  const button = (i: number): HTMLButtonElement => els.now.querySelectorAll<HTMLButtonElement>(".act-forget")[i]!;
  button(0).click();
  d.hold();
  button(0).click();
  button(2).focus();
  button(2).click();
  await settle();
  d.release();
  await settle();
  expect(labels(els)).toStrictEqual(["<b>No car</b>", "Flat in Estrela"]);
  expect(button(1).textContent).toBe("Delete this line?");
  expect(document.activeElement).toBe(button(1));
  expect(d.posts).toHaveLength(1);
});

const shownFacts = (els: MemoryControllerEls): (string | null)[] => [...els.facts.querySelectorAll(".fact-row:not([hidden]) .fact-text")].map((e) => e.textContent);
function type(field: HTMLInputElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
}

test("Facts: Find a fact narrows the list by any word, whatever the case and accents, and says when nothing fits", async () => {
  const d = daemon(undefined, [fact("F1", "Prefers tea"), fact("F2", "Sister lives in Málaga"), fact("F3", "Lives in Kyiv")]);
  const { els } = make(d);
  section(els, "facts").click();
  const find = els.facts.querySelector<HTMLInputElement>("input[type=search]")!;
  expect(find.hidden).toBe(true);
  await settle();
  expect([find.hidden, find.getAttribute("aria-label")]).toEqual([false, "Find a fact"]);
  type(find, "LIVES malaga");
  expect(shownFacts(els)).toEqual(["Sister lives in Málaga"]);
  type(find, "coffee");
  expect(shownFacts(els)).toEqual([]);
  expect(els.facts.querySelector(".fact-none")?.textContent).toBe("No fact with “coffee”.");
  type(find, "");
  expect(shownFacts(els)).toHaveLength(3);
  expect(els.facts.querySelector(".fact-none")?.textContent).toBe("");
  expect(d.gets.filter((g) => g === "/memory/facts")).toHaveLength(1);
});

test("Facts: what was typed in Find stays over a refresh; coming back starts with the whole list", async () => {
  const d = daemon();
  const { c, els } = make(d);
  section(els, "facts").click();
  await settle();
  const find = els.facts.querySelector<HTMLInputElement>("input[type=search]")!;
  find.focus();
  type(find, "kyiv");
  d.facts.push(fact("F3", "Works in Kyiv"), fact("F4", "Has a cat"));
  c.onShown();
  await settle();
  expect(shownFacts(els)).toEqual(["Lives in Kyiv", "Works in Kyiv"]);
  expect([find.value, document.activeElement === find]).toEqual(["kyiv", true]);
  c.home();
  section(els, "facts").click();
  await settle();
  expect([find.value, shownFacts(els).length]).toEqual(["", 4]);
});

test("Facts: Esc in Find clears it first, and from an empty one goes back", async () => {
  const { c, els, keys } = make(daemon());
  keys.append(els.facts);
  section(els, "facts").click();
  await settle();
  const find = els.facts.querySelector<HTMLInputElement>("input[type=search]")!;
  find.focus();
  type(find, "tea");
  const press = (): boolean => find.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
  press();
  expect([find.value, c.view(), shownFacts(els).length]).toEqual(["", "facts", 2]);
  press();
  expect(c.view()).toBe("home");
});

test("Facts: a question on a fact that Find hides is dropped, and after a forget the focus stays among the facts found", async () => {
  const d = daemon(undefined, [fact("F1", "Prefers tea"), fact("F2", "Lives in Kyiv"), fact("F3", "Has a cat"), fact("F4", "Works in Kyiv")]);
  const { c, els } = make(d);
  section(els, "facts").click();
  await settle();
  const find = els.facts.querySelector<HTMLInputElement>("input[type=search]")!;
  const forget = (id: string): HTMLButtonElement => els.facts.querySelector<HTMLButtonElement>(`[data-fact-id="${id}"] .act-forget`)!;
  forget("F1").click();
  expect(c.asking()).toBe(true);
  type(find, "kyiv");
  expect(c.asking()).toBe(false);
  for (const [id, left] of [["F2", "F4"], ["F4", undefined]] as const) {
    forget(id).focus();
    forget(id).click();
    forget(id).click();
    await settle();
    expect(document.activeElement).toBe(left === undefined ? find : els.facts.querySelector(`[data-fact-id="${left}"] .act-edit`));
  }
  expect(d.posts.map((p) => (p.body as { fact_id: string }).fact_id)).toEqual(["F2", "F4"]);
});

test("Facts: when the engine goes while Find has the keys, the field goes and the focus is on Back", async () => {
  const { c, els } = make(daemon());
  c.onLivenessState("connected");
  section(els, "facts").click();
  await settle();
  const find = els.facts.querySelector<HTMLInputElement>("input[type=search]")!;
  find.focus();
  c.onLivenessState("unreachable");
  expect(find.hidden).toBe(true);
  expect(document.activeElement).toBe(els.back);
});

test("Rules is a section too: the list is read on opening and on coming back, and a rule is changed and removed there", async () => {
  const d = daemon();
  const { c, els, keys } = make(d);
  keys.append(els.rules);
  await settle();
  expect(d.gets).toEqual([]);
  section(els, "rules").click();
  await settle();
  const rules = (): (string | null)[] => [...els.rules.querySelectorAll(".rules-text")].map((e) => e.textContent);
  const press = (name: string): void => [...els.rules.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!.click();
  expect([els.title.textContent, els.rules.hidden]).toEqual(["Rules", false]);
  expect(rules()).toEqual(["Always include prices.", "Answer in two sentences."]);
  press("Edit: Always include prices.");
  els.rules.querySelector("input")!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
  expect([c.view(), els.rules.querySelector("input")]).toEqual(["rules", null]);
  press("Edit: Always include prices.");
  els.rules.querySelector("input")!.value = "Always include prices in euros.";
  c.onShown();
  await settle();
  press("Save");
  await settle();
  press("Remove: Answer in two sentences.");
  await settle();
  expect(d.rules).toEqual(["Always include prices in euros."]);
  d.rules.push("No jokes.");
  c.onShown();
  await settle();
  expect(rules()).toEqual(["Always include prices in euros.", "No jokes."]);
  c.home();
  await settle();
  expect(els.rules.hidden).toBe(true);
});

test("Rules follow the connection: gone with the engine, back with it", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.onLivenessState("connected");
  c.open("rules");
  await settle();
  d.down = true;
  c.onLivenessState("unreachable");
  await settle();
  expect(els.rules.textContent).toContain("I couldn't read your rules.");
  d.down = false;
  c.onLivenessState("connected");
  await settle();
  expect(els.rules.querySelectorAll("li")).toHaveLength(2);
  expect(els.rules.textContent).not.toContain("couldn't");
});

test("Rules: leaving in the middle of an edit ends it, and opening reads the rules again", async () => {
  const d = daemon();
  const { c, els } = make(d);
  c.open("rules");
  await settle();
  els.rules.querySelector<HTMLButtonElement>('[aria-label="Edit: Always include prices."]')!.click();
  els.rules.querySelector("input")!.value = "Always inc";
  els.back.click();
  d.rules.push("No jokes.");
  c.open("rules");
  await settle();
  expect(els.rules.querySelectorAll("input")).toHaveLength(0);
  expect([...els.rules.querySelectorAll(".rules-text")].map((e) => e.textContent)).toEqual(["Always include prices.", "Answer in two sentences.", "No jokes."]);
});

test("Facts: Find keeps a fact that is being edited in sight", async () => {
  const { els } = make(daemon());
  section(els, "facts").click();
  await settle();
  const find = els.facts.querySelector<HTMLInputElement>("input[type=search]")!;
  els.facts.querySelector<HTMLButtonElement>('[data-fact-id="F1"] .act-edit')!.click();
  els.facts.querySelector("textarea")!.value = "Prefers gre";
  type(find, "kyiv");
  expect(shownFacts(els)).toEqual(["Prefers tea", "Lives in Kyiv"]);
  expect(els.facts.querySelector("textarea")!.value).toBe("Prefers gre");
  [...els.facts.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
  type(find, "kyi");
  expect(shownFacts(els)).toEqual(["Lives in Kyiv"]);
});

test("a forget that Engine refuses keeps the list, says so at that line, and can be tried again", async () => {
  const d = daemon();
  d.now = page();
  const { c, els } = make(d);
  for (const [at, rows, said] of [
    ["facts", ".fact-row", "Engine did not forget this. It is still in the list."],
    ["now", "[data-line-id]", "Engine did not delete this. It is still in the list."],
  ] as const) {
    c.open(at);
    await settle();
    const before = els[at].querySelectorAll(rows).length;
    const row = els[at].querySelector<HTMLElement>(rows)!;
    const forget = row.querySelector<HTMLButtonElement>(".act-forget")!;
    const ask = forget.textContent;
    const twice = async (): Promise<void> => { forget.click(); forget.click(); await settle(); };
    d.postStatus = 400;
    await twice();
    await twice();
    expect(els[at].querySelectorAll(rows)).toHaveLength(before);
    expect([...row.querySelectorAll('[role="status"]')].map((n) => n.textContent)).toEqual([said]);
    expect([forget.textContent, forget.disabled, c.asking()]).toEqual([ask, false, false]);
    d.postStatus = undefined;
    await twice();
    expect(els[at].querySelectorAll(rows)).toHaveLength(before - 1);
  }
});
