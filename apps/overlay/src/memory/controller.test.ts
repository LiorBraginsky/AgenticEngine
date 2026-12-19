/**
 * The Memory window: home is a list of sections; History is the one conversation (latest at the
 * bottom, date and time on each message, a forgotten one as a placeholder); Facts lists what
 * Engine knows with Edit and Forget; Esc or Back returns home. The open section follows the
 * banner's liveness: cleared when the daemon goes down, re-fetched when it is back, no re-fetch
 * on a repeated poll. A History row has a quiet Forget / Forget this whole day, asked in place,
 * then the feed is re-read. happy-dom via test-setup/dom-preload; a fake daemon behind fetchFn.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryController, type MemoryController, type MemoryControllerEls } from "./controller.js";
import { fakeConversation, history, type FakeConversation } from "../conversation/fake-daemon.test-util.js";
import type { DistilledFactView } from "./types.js";
import { createConversationFeed } from "../conversation/feed.js";
import { attachFeedView } from "../conversation/feed-view.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const made: HTMLElement[] = [];
/** The controller's clock; `later()` moves it past the confirm guard. */
const clock = { now: NOW };
const later = (ms = 500): void => { clock.now += ms; };
afterEach(() => { for (const e of made.splice(0)) e.remove(); clock.now = NOW; });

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
  /** The status the next POSTs answer with (204 when left out). */
  postStatus?: number;
  /** Hold the next GET answers until release() (to see what happens while a load is out). */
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
    down: false,
    posts: [],
    gets: [],
    fetchFn: (url, init) => {
      if (d.down) return Promise.reject(new Error("connection refused"));
      const u = new URL(url);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { fact_id?: string; replacement?: string; target_type?: string; message_id?: string; from?: number; to?: number };
        d.posts.push({ url: u.pathname, body });
        if (d.postStatus !== undefined) return Promise.resolve(new Response(null, { status: d.postStatus }));
        if (body.target_type === "message" || body.target_type === "day") {
          const all = d.conv.all;
          const hits = all.filter((m) => m.content !== "[forgotten]" && (body.target_type === "message" ? m.id === body.message_id : m.created_at >= body.from! && m.created_at < body.to!));
          for (const m of hits) all[all.indexOf(m)] = { ...m, content: "[forgotten]" };
          return Promise.resolve(Response.json({ erased: hits.length }));
        }
        if (u.pathname === "/memory/forget") d.facts = d.facts.filter((f) => f.id !== body.fact_id);
        if (u.pathname === "/memory/edit") d.facts = d.facts.map((f) => (f.id === body.fact_id ? { ...f, fact: body.replacement ?? "", authored_by: "human" } : f));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      d.gets.push(u.pathname + u.search);
      const answer = (): Response => {
        const reply = u.pathname === "/memory/facts"
          ? { facts: d.facts }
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
    now: () => clock.now,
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
  expect(rows.every((r) => /\d:\d\d/.test(r.querySelector(".feed-time")?.textContent ?? ""))).toBe(true);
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
  // Back up: the conversation shows again.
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
  c.onLivenessState("connected"); // unauthorized -> connected: recovers without a restart
  await settle();
  expect(els.facts.querySelectorAll(".fact-row")).toHaveLength(2);

  d.postStatus = 400;
  forgetFirst();
  await settle();
  expect(els.facts.textContent).toBe("Action rejected by the engine — please refresh and retry.");

  c.home(); // open Facts again
  section(els, "facts").click();
  await settle();
  d.postStatus = 404;
  d.facts = d.facts.slice(1); // someone else removed F1 already
  const gets = d.gets.length;
  forgetFirst();
  await settle();
  expect(d.gets.length).toBe(gets + 1); // a re-fetch reconciles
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

// ── Forget on a History row ──
const row = (els: MemoryControllerEls, key: string): HTMLElement => els.history.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
const press = (r: HTMLElement, cls: string): void => { r.querySelector<HTMLElement>(cls)!.click(); };
async function inHistory(d: Daemon): Promise<{ c: MemoryController; els: MemoryControllerEls; keys: HTMLElement }> {
  const m = make(d);
  m.c.open("history");
  await settle();
  return m;
}

test("History: a quiet Forget and Forget this whole day beside each stored message's time; none on a forgotten one", async () => {
  const msgs = history(70, NOW);
  msgs[68] = { ...msgs[68]!, content: "[forgotten]" };
  const { els } = await inHistory(daemon(msgs));
  expect([...row(els, "m69").querySelectorAll(".feed-meta .msg-actions button")].map((b) => b.textContent)).toEqual(["Forget", "Forget this whole day"]);
  expect(row(els, "m69").querySelector(".feed-meta .feed-time")).not.toBeNull();
  expect(row(els, "m68").querySelector(".msg-actions")).toBeNull();
});

test("History Forget asks in place first; Cancel and Esc close the question unsent, Esc stays in History", async () => {
  const d = daemon();
  const { c, els, keys } = await inHistory(d);
  press(row(els, "m60"), ".msg-forget");
  expect(row(els, "m60").querySelector(".confirming .msg-question")!.textContent).toBe("Forget this message?");
  expect(document.activeElement).toBe(row(els, "m60").querySelector(".msg-cancel"));
  press(row(els, "m60"), ".msg-cancel");
  expect(row(els, "m60").querySelector(".confirming")).toBeNull();
  expect(document.activeElement).toBe(row(els, "m60").querySelector(".msg-forget"));
  press(row(els, "m60"), ".msg-forget-day");
  expect(row(els, "m60").querySelector(".msg-question")!.textContent).toBe("Forget everything said today?");
  row(els, "m60").querySelector(".msg-confirm")!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
  expect(row(els, "m60").querySelector(".confirming")).toBeNull();
  expect(c.view()).toBe("history");
  esc(keys); // with no question open, Esc returns home as before
  expect(c.view()).toBe("home");
  expect(d.posts).toEqual([]);
});

test("History Forget confirmed: sends the id, re-reads older pages too, keeps the rows and the place", async () => {
  const d = daemon();
  const { els } = await inHistory(d);
  els.history.scrollTop = 0;
  els.history.dispatchEvent(new window.Event("scroll") as unknown as Event);
  await settle();
  expect(row(els, "m20").querySelector(".turn")!.textContent).toBe("message 20"); // on the older page
  els.history.scrollTop = 40;
  press(row(els, "m20"), ".msg-forget");
  later();
  press(row(els, "m20"), ".msg-confirm");
  expect(row(els, "m20").querySelector(".msg-confirm")!.textContent).toBe("Forgetting…");
  await settle();
  expect(d.posts).toEqual([{ url: "/memory/forget", body: { target_type: "message", message_id: "m20" } }]);
  expect(row(els, "m20").querySelector(".feed-forgotten")?.textContent).toBe("Forgotten message");
  expect(row(els, "m21").querySelector(".turn")!.textContent).toBe("message 21");
  expect(els.history.querySelectorAll(".feed-row")).toHaveLength(60);
  expect(els.history.scrollTop).toBe(40);
  expect(document.activeElement).toBe(els.history);
});

test("History Forget this whole day: local midnight to the next local midnight of that message; other days stay", async () => {
  const msgs = history(6, NOW);
  msgs[0] = { ...msgs[0]!, created_at: NOW - 3 * 86_400_000 };
  const d = daemon(msgs);
  const { els } = await inHistory(d);
  press(row(els, "m3"), ".msg-forget-day");
  later();
  press(row(els, "m3"), ".msg-confirm");
  await settle();
  const from = new Date(msgs[3]!.created_at);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  expect(d.posts).toEqual([{ url: "/memory/forget", body: { target_type: "day", from: from.getTime(), to: to.getTime() } }]);
  // The forgotten day is one quiet row, not five.
  expect([...els.history.querySelectorAll(".feed-row")].map((r) => r.querySelector(".feed-forgotten")?.textContent ?? null)).toEqual([null, "5 forgotten messages"]);
});

test("History Forget errors show the fact actions' messages: locked, daemon down, rejected", async () => {
  for (const [setup, text] of [
    [(d: Daemon) => { d.postStatus = 401; }, "Token rejected"],
    [(d: Daemon) => { d.down = true; }, "Daemon unreachable"],
    [(d: Daemon) => { d.postStatus = 400; }, "Action rejected by the engine"],
  ] as const) {
    const d = daemon();
    const { els } = await inHistory(d);
    press(row(els, "m69"), ".msg-forget");
    setup(d);
    later();
    press(row(els, "m69"), ".msg-confirm");
    await settle();
    expect(els.history.textContent).toContain(text);
    expect(els.history.querySelector(".feed-row")).toBeNull();
  }
});

test("the palette's feed (no rowActions) has no Forget control", async () => {
  const conv = fakeConversation(history(4, NOW));
  const scroller = host();
  const view = attachFeedView({ scroller, feed: createConversationFeed({ loadPage: conv.loadPage }), now: () => NOW });
  await view.refresh();
  expect(scroller.querySelectorAll(".feed-row")).toHaveLength(4);
  expect(scroller.querySelector(".msg-actions, .feed-meta, button")).toBeNull();
  view.dispose();
});

// ── The question cannot be confirmed by accident ──
const clickWith = (el: Element, detail: number): void => {
  el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail }) as unknown as Event);
};

test("a double click on Forget or on Forget this whole day sends nothing; the question opens below, Cancel first", async () => {
  const d = daemon();
  const { els } = await inHistory(d);
  for (const cls of [".msg-forget", ".msg-forget-day"]) {
    clickWith(row(els, "m60").querySelector(cls)!, 1);
    const box = row(els, "m60").querySelector(".msg-actions.confirming")!;
    expect([...box.querySelectorAll("button")].map((b) => b.className)).toEqual(["msg-act msg-cancel", "msg-act msg-confirm"]);
    // The second press of the double click: on the destructive button, as detail 2, and quick.
    clickWith(row(els, "m60").querySelector(".msg-confirm")!, 2);
    later(100);
    clickWith(row(els, "m60").querySelector(".msg-confirm")!, 1); // a quick single press, 100 ms in
    await settle();
    expect(d.posts).toEqual([]);
    expect(row(els, "m60").querySelector(".msg-confirm")!.textContent).not.toBe("Forgetting…");
    press(row(els, "m60"), ".msg-cancel");
  }
});

test("Enter twice quickly on Forget sends nothing: the focus is on Cancel, and Enter on the action is ignored at first", async () => {
  const d = daemon();
  const { els } = await inHistory(d);
  // Enter on a button is a click with detail 0, on the focused element.
  const enter = (): void => clickWith(document.activeElement!, 0);
  row(els, "m60").querySelector<HTMLElement>(".msg-forget")!.focus();
  enter();
  expect(document.activeElement).toBe(row(els, "m60").querySelector(".msg-cancel"));
  enter(); // the second Enter cancels
  expect(row(els, "m60").querySelector(".confirming")).toBeNull();
  // Auto-repeat on the action itself right after asking is ignored too.
  press(row(els, "m60"), ".msg-forget");
  row(els, "m60").querySelector<HTMLElement>(".msg-confirm")!.focus();
  enter();
  later(399);
  enter();
  await settle();
  expect(d.posts).toEqual([]);
});

test("a deliberate later click or Enter on the action sends once", async () => {
  for (const detail of [1, 0]) {
    const d = daemon();
    const { els } = await inHistory(d);
    press(row(els, "m60"), ".msg-forget");
    later(400);
    clickWith(row(els, "m60").querySelector(".msg-confirm")!, detail);
    await settle();
    expect(d.posts).toEqual([{ url: "/memory/forget", body: { target_type: "message", message_id: "m60" } }]);
  }
});

test("the question says facts stay; the day question uses the feed's locale", async () => {
  const msgs = history(4, NOW);
  msgs[0] = { ...msgs[0]!, created_at: Date.UTC(2026, 11, 12, 12, 0) };
  const d = daemon(msgs);
  const els = makeEls();
  const c = createMemoryController({ api: { fetchFn: d.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK" }, els, keys: host(), now: () => clock.now, locale: "en-GB" });
  c.start();
  c.open("history");
  await settle();
  press(row(els, "m1"), ".msg-forget");
  expect(row(els, "m1").querySelector(".msg-note")!.textContent).toBe("Facts Engine already learned from it stay. Remove them under Facts.");
  press(row(els, "m1"), ".msg-cancel");
  press(row(els, "m0"), ".msg-forget-day");
  expect(row(els, "m0").querySelector(".msg-question")!.textContent).toBe("Forget everything said on 12 Dec?");
  expect(row(els, "m0").querySelector(".msg-note")!.textContent).toBe("Facts Engine already learned from that day stay. Remove them under Facts.");
});

test("each row's actions are one tab stop, the arrow keys move between them, and each says which message it acts on", async () => {
  const d = daemon();
  const { els } = await inHistory(d);
  const one = row(els, "m60").querySelector<HTMLElement>(".msg-forget")!;
  const day = row(els, "m60").querySelector<HTMLElement>(".msg-forget-day")!;
  expect([one.tabIndex, day.tabIndex]).toEqual([0, -1]);
  const time = row(els, "m60").querySelector(".feed-time")!.textContent!;
  expect(one.getAttribute("aria-label")).toBe(`Forget message from ${time}`);
  expect(day.getAttribute("aria-label")).toBe("Forget everything said today");
  one.focus();
  one.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }) as unknown as Event);
  expect(document.activeElement).toBe(day);
  day.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }) as unknown as Event);
  expect(document.activeElement).toBe(one);
});

test("an open Forget question closes on Esc wherever the focus is, and on leaving History: never found open on return", async () => {
  const d = daemon();
  const { c, els, keys } = await inHistory(d);
  press(row(els, "m60"), ".msg-forget");
  els.history.focus(); // the focus left the question
  esc(keys);
  expect(els.history.querySelector(".confirming")).toBeNull();
  expect(c.view()).toBe("history"); // the first Esc closes the question only
  press(row(els, "m60"), ".msg-forget-day");
  els.back.click(); // leave History with the question open
  expect(c.view()).toBe("home");
  later(); // past the confirm guard: an open question would be armed now
  c.open("history");
  await settle();
  expect(els.history.querySelector(".confirming")).toBeNull();
  expect(row(els, "m60").querySelector(".msg-forget")).not.toBeNull();
  expect(d.posts).toEqual([]);
});

test("an open Forget question goes when History shows a state message: Esc then goes home, and recovery shows no question", async () => {
  const d = daemon();
  const { c, els, keys } = await inHistory(d);
  c.onLivenessState("connected");
  press(row(els, "m60"), ".msg-forget");
  c.onLivenessState("unreachable"); // History shows the down message instead of the rows
  expect(els.history.querySelector(".confirming")).toBeNull();
  esc(keys); // not swallowed by a question nobody sees
  expect(c.view()).toBe("home");
  c.open("history");
  await settle();
  press(row(els, "m60"), ".msg-forget-day");
  c.onLivenessState("connected"); // back up: History re-fetches
  c.onLivenessState("unauthorized");
  later();
  c.onLivenessState("connected");
  await settle();
  expect(row(els, "m60").querySelector(".confirming")).toBeNull();
  expect(row(els, "m60").querySelector(".msg-forget")).not.toBeNull();
  expect(d.posts).toEqual([]);
});

test("an open Forget question goes when the window is shown again: Esc then goes home", async () => {
  const d = daemon();
  const { c, els, keys } = await inHistory(d);
  press(row(els, "m60"), ".msg-forget");
  later(); // past the confirm guard: a question still open would be armed now
  c.onShown(); // the window was hidden with the question open, and comes back
  expect(els.history.querySelector(".confirming")).toBeNull();
  expect(row(els, "m60").querySelector(".msg-forget")).not.toBeNull();
  await settle();
  esc(keys);
  expect(c.view()).toBe("home");
  expect(d.posts).toEqual([]);
});

test("hidden row actions are not clickable: pointer-events none until the row is hovered, focused or asking", () => {
  const css = readFileSync(join(import.meta.dir, "memory-view.css"), "utf8");
  const rule = (selector: string): string => css.split("\n").find((l) => l.startsWith(`${selector} {`)) ?? "";
  expect(rule(".mem-root .msg-actions")).toContain("opacity: 0;");
  expect(rule(".mem-root .msg-actions")).toContain("pointer-events: none;");
  const shown = rule(".mem-root .feed-row:hover .msg-actions, .mem-root .feed-row:focus-within .msg-actions, .mem-root .msg-actions.confirming");
  expect(shown).toContain("opacity: 1;");
  expect(shown).toContain("pointer-events: auto;");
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
    now: () => clock.now,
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
  expect(document.activeElement).toBe(els.facts.querySelector(".act-edit")); // the same fact, redrawn
  // A quiet re-fetch on show redraws the rows under the focus too.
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

test("dropQuestions closes History's question and an armed fact Forget unsent", async () => {
  const d = daemon();
  const { c, els } = make(d);
  section(els, "facts").click();
  await settle();
  const forget = els.facts.querySelector<HTMLButtonElement>(".act-forget")!;
  forget.click();
  c.dropQuestions();
  expect(c.asking()).toBe(false);
  expect(forget.textContent).toBe("Forget fact");
  forget.click(); // asks again, not confirms
  expect(d.posts).toEqual([]);
  expect(c.asking()).toBe(true);
  c.home();
  // An armed button left behind in the hidden Facts list is not a question on screen.
  expect(c.asking()).toBe(false);
  c.open("history");
  await settle();
  press(row(els, "m60"), ".msg-forget");
  expect(c.asking()).toBe(true);
  later();
  c.dropQuestions();
  expect(c.asking()).toBe(false);
  expect(document.activeElement).toBe(row(els, "m60").querySelector(".msg-forget"));
  expect(d.posts).toEqual([]);
});
