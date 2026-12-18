/**
 * The memory line under an Engine reply, drawn by the shared feed view (palette chat, Memory
 * History) from the actions the daemon sent with the reply, and its one-line summary in the card.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationAction } from "@agentic/contracts";
import { createConversationFeed } from "./feed.js";
import { attachFeedView, type FeedView } from "./feed-view.js";
import { actionSummary, type ActionLineDeps } from "./action-line.js";
import { fakeConversation, type Msg } from "./fake-daemon.test-util.js";
import { buildMessageActions } from "../memory/message-actions.js";
import { renderConversation } from "../widgets/conversation.js";
import { createCardFeed } from "../widgets/card-feed.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const TEA = "11111111-1111-4111-8111-111111111111";
const OAT = "22222222-2222-4222-8222-222222222222";
const CITY = "33333333-3333-4333-8333-333333333333";
let scroller: HTMLElement | undefined;
let view: FeedView | undefined;
afterEach(() => { view?.dispose(); scroller?.remove(); view = undefined; scroller = undefined; });

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

const turn = (actions?: ConversationAction[]): Msg[] => [
  { id: "u1", role: "user", content: "what do I drink?", created_at: NOW - 2000 },
  { id: "e1", role: "assistant", content: "Oolong, with oat milk.", created_at: NOW - 1000, ...(actions ? { actions } : {}) },
];

const MIXED: ConversationAction[] = [
  { kind: "recalled", text: "likes oolong tea", fact_id: TEA },
  { kind: "recalled", text: "takes oat milk", fact_id: OAT },
  { kind: "remembered", text: "lives in Lisbon", fact_id: CITY },
];

async function draw(msgs: Msg[], opts: { memoryActions?: ActionLineDeps; rowActions?: Parameters<typeof attachFeedView>[0]["rowActions"] } = {}): Promise<HTMLElement> {
  const el = document.createElement("div");
  document.body.appendChild(el);
  scroller = el;
  const conv = fakeConversation(msgs);
  view = attachFeedView({ scroller: el, feed: createConversationFeed({ loadPage: conv.loadPage }), now: () => NOW, ...opts });
  await view.refresh();
  return el;
}

const toggle = (el: HTMLElement): HTMLButtonElement => el.querySelector<HTMLButtonElement>(".feed-acts-toggle")!;
const items = (el: HTMLElement): string[] => [...el.querySelectorAll(".feed-act")].map((li) => li.textContent ?? "");
const heads = (el: HTMLElement): string[] => [...el.querySelectorAll(".feed-acts-head")].map((h) => h.textContent ?? "");

test("collapsed: one line of verb and count under the reply, same kinds counted together", async () => {
  const el = await draw(turn(MIXED));
  const lines = el.querySelectorAll(".feed-acts");
  expect(lines.length).toBe(1);
  expect(lines[0]!.closest<HTMLElement>(".feed-row")!.dataset.key).toBe("e1");
  expect(toggle(el).textContent).toBe("Recalled 2 facts · Remembered 1 fact");
  expect(toggle(el).tagName).toBe("BUTTON");
  expect(toggle(el).getAttribute("aria-expanded")).toBe("false");
  expect(el.querySelector(".feed-acts-list")).toBeNull();
  // The fact texts are not shown until the line is opened.
  expect(el.textContent).not.toContain("lives in Lisbon");
});

test("no line for a reply without actions, a user message or a forgotten reply", async () => {
  const el = await draw([
    ...turn(),
    { id: "u2", role: "user", content: "and?", created_at: NOW - 500 },
    { id: "e2", role: "assistant", content: "[forgotten]", created_at: NOW - 400, actions: MIXED },
  ]);
  expect(el.querySelector(".feed-acts")).toBeNull();
});

test("summary words: every verb with its count of facts, one or many", () => {
  expect(actionSummary([{ kind: "recalled", text: "x" }])).toBe("Recalled 1 fact");
  expect(actionSummary([{ kind: "remembered" }])).toBe("Remembered 1 fact");
  expect(actionSummary([{ kind: "remembered" }, { kind: "remembered", text: "y" }])).toBe("Remembered 2 facts");
  expect(actionSummary([{ kind: "forgot" }])).toBe("Forgot 1 fact");
  expect(actionSummary([{ kind: "forgot" }, { kind: "forgot" }])).toBe("Forgot 2 facts");
  expect(actionSummary([...MIXED, { kind: "forgot" }])).toBe("Recalled 2 facts · Remembered 1 fact · Forgot 1 fact");
  expect(actionSummary([{ kind: "remembered", failed: true }, { kind: "forgot", failed: true }])).toBe("Could not remember 1 fact · Could not forget 1 fact");
});

test("a click opens the facts grouped under their verb and a second click closes it; the focus stays on the line", async () => {
  const el = await draw(turn([...MIXED, { kind: "forgot" }]));
  toggle(el).focus();
  toggle(el).click();
  expect(toggle(el).getAttribute("aria-expanded")).toBe("true");
  const list = el.querySelector<HTMLElement>(".feed-acts-list")!;
  expect(toggle(el).getAttribute("aria-controls")).toBe(list.id);
  // The verb once, as a heading; the facts bare under it. A forget has no text: its count.
  expect(heads(el)).toEqual(["Recalled", "Remembered", "Forgot 1 fact"]);
  expect(items(el)).toEqual(["likes oolong tea", "takes oat milk", "lives in Lisbon"]);
  expect(document.activeElement).toBe(toggle(el));
  toggle(el).click();
  expect(toggle(el).getAttribute("aria-expanded")).toBe("false");
  expect(el.querySelector(".feed-acts-list")).toBeNull();
});

test("a failed action is visible in words, with no internals and no text; with no fact named there is nothing to open", async () => {
  const el = await draw(turn([{ kind: "remembered", failed: true }, { kind: "forgot" }]), {
    rowActions: (m) => (m.role === "engine"
      ? buildMessageActions({ message: m, now: NOW, clock: () => NOW, onAsk: () => undefined, onCancel: () => undefined, onConfirm: () => undefined })
      : undefined),
  });
  expect(el.querySelector(".feed-acts-plain")?.textContent).toBe("Forgot 1 fact · Could not remember 1 fact");
  expect(el.querySelector(".feed-acts-toggle")).toBeNull();
  expect(el.querySelector(".feed-act-undo")).toBeNull();
  // No line button to hold the row's tab stop: Forget keeps its own.
  expect(el.querySelector<HTMLElement>(".msg-forget")!.tabIndex).toBe(0);
});

test("remembered facts the daemon does not name are counted, with no claim about why", async () => {
  const el = await draw(turn([{ kind: "remembered" }, { kind: "remembered", text: "lives in Lisbon", fact_id: CITY }, { kind: "remembered" }]));
  toggle(el).click();
  expect(heads(el)).toEqual(["Remembered"]);
  expect(items(el)).toEqual(["lives in Lisbon", "2 more facts"]);
  view?.dispose();
  scroller?.remove();
  const mixed = await draw(turn([{ kind: "remembered" }, { kind: "recalled", text: "likes oolong tea", fact_id: TEA }]));
  toggle(mixed).click();
  expect(heads(mixed)).toEqual(["Recalled", "Remembered 1 fact"]);
  view?.dispose();
  scroller?.remove();
  // Nothing named: plain words, nothing to open or undo.
  const plain = await draw(turn([{ kind: "remembered" }]), { memoryActions: { undo: async () => true, openFact: () => undefined } });
  expect(plain.querySelector(".feed-acts")?.textContent).toBe("Remembered 1 fact");
  expect(plain.querySelector(".feed-acts button")).toBeNull();
});

test("after Undo the item reads as undone until the next read, which shows what the daemon says; a fact id that turns up on that line later gets no Undo", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  scroller = el;
  const conv = fakeConversation(turn([{ kind: "remembered", text: "likes oolong tea", fact_id: TEA }]));
  const calls: string[] = [];
  view = attachFeedView({ scroller: el, feed: createConversationFeed({ loadPage: conv.loadPage }), now: () => NOW, memoryActions: { undo: async (id) => { calls.push(id); return true; } } });
  await view.refresh();
  toggle(el).click();
  el.querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
  await settle();
  expect(items(el)).toEqual(["likes oolong tea (undone)"]);
  // The daemon now counts the remember only.
  conv.all[1] = { ...conv.all[1]!, actions: [{ kind: "remembered" }] };
  await view.refresh();
  expect(el.querySelector(".feed-acts")?.textContent).toBe("Remembered 1 fact");
  // Were the line ever handed another fact of the same text, it would not offer Undo again.
  conv.all[1] = { ...conv.all[1]!, actions: [{ kind: "remembered", text: "likes oolong tea", fact_id: OAT }] };
  await view.refresh();
  expect(toggle(el).getAttribute("aria-expanded")).toBe("true"); // still open from before
  expect(items(el)).toEqual(["likes oolong tea"]);
  expect(el.querySelector(".feed-act-undo")).toBeNull();
  expect(calls).toEqual([TEA]);
});

test("Undo forgets the remembered fact once, then the item reads as undone", async () => {
  const calls: string[] = [];
  let finish: (ok: boolean) => void = () => undefined;
  const el = await draw(turn([...MIXED, { kind: "recalled", text: "lives in Lisbon", fact_id: CITY }]), {
    memoryActions: { undo: (id) => { calls.push(id); return new Promise((r) => { finish = r; }); } },
  });
  toggle(el).click();
  const undo = el.querySelectorAll<HTMLButtonElement>(".feed-act-undo");
  expect(undo.length).toBe(1); // only the remembered fact has Undo
  undo[0]!.click();
  el.querySelector<HTMLButtonElement>(".feed-act-undo")!.click(); // a second press while it runs
  expect(calls).toEqual([CITY]);
  expect(el.querySelector<HTMLButtonElement>(".feed-act-undo")!.textContent).toBe("Undoing…");
  finish(true);
  await settle();
  expect(calls).toEqual([CITY]);
  expect(el.querySelector(".feed-act-undo")).toBeNull();
  expect(items(el)).toEqual(["likes oolong tea", "takes oat milk", "lives in Lisbon", "lives in Lisbon (undone)"]); // only the remember reads as undone
});

test("Undo under one reply marks only that reply's remember as undone", async () => {
  const msgs: Msg[] = [
    ...turn([{ kind: "remembered", text: "lives in Lisbon", fact_id: CITY }]),
    { id: "u2", role: "user", content: "and?", created_at: NOW - 500 },
    { id: "e2", role: "assistant", content: "Noted.", created_at: NOW - 400, actions: [{ kind: "remembered", text: "lives in Lisbon", fact_id: CITY }] },
  ];
  const el = await draw(msgs, { memoryActions: { undo: async () => true } });
  const row = (key: string): HTMLElement => el.querySelector<HTMLElement>(`.feed-row[data-key="${key}"]`)!;
  row("e1").querySelector<HTMLButtonElement>(".feed-acts-toggle")!.click();
  row("e2").querySelector<HTMLButtonElement>(".feed-acts-toggle")!.click();
  row("e1").querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
  await settle();
  expect(items(row("e1"))).toEqual(["lives in Lisbon (undone)"]);
  // The other line does not read as undone, and no longer offers to undo a fact that is gone.
  expect(items(row("e2"))).toEqual(["lives in Lisbon"]);
  expect(row("e2").querySelector(".feed-act-undo")).toBeNull();
});

test("two lines with one fact: while one line's Undo runs the other line's Undo is disabled", async () => {
  const msgs: Msg[] = [
    ...turn([{ kind: "remembered", text: "lives in Lisbon", fact_id: CITY }]),
    { id: "u2", role: "user", content: "and?", created_at: NOW - 500 },
    { id: "e2", role: "assistant", content: "Noted.", created_at: NOW - 400, actions: [{ kind: "remembered", text: "lives in Lisbon", fact_id: CITY }] },
  ];
  const calls: string[] = [];
  let finish: (ok: boolean) => void = () => undefined;
  const el = await draw(msgs, { memoryActions: { undo: (id) => { calls.push(id); return new Promise((r) => { finish = r; }); } } });
  const row = (key: string): HTMLElement => el.querySelector<HTMLElement>(`.feed-row[data-key="${key}"]`)!;
  row("e1").querySelector<HTMLButtonElement>(".feed-acts-toggle")!.click();
  row("e2").querySelector<HTMLButtonElement>(".feed-acts-toggle")!.click();
  row("e1").querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
  const other = row("e2").querySelector<HTMLButtonElement>(".feed-act-undo")!;
  expect(other.disabled).toBe(true);
  other.click();
  expect(calls).toEqual([CITY]);
  finish(false);
  await settle();
  // It failed: the fact is still there, so either line may try again.
  expect(row("e2").querySelector<HTMLButtonElement>(".feed-act-undo")!.disabled).toBe(false);
});

test("when Undo resolves the focus goes to the line's toggle only if it was in that line or lost; focus moved elsewhere stays", async () => {
  const outside = document.createElement("input");
  document.body.appendChild(outside);
  try {
    for (const where of ["line", "lost", "outside"] as const) {
      view?.dispose();
      scroller?.remove();
      let finish: (ok: boolean) => void = () => undefined;
      const el = await draw(turn(MIXED), { memoryActions: { undo: () => new Promise((r) => { finish = r; }) } });
      toggle(el).click();
      el.querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
      if (where === "outside") outside.focus();
      if (where === "lost") (document.activeElement as HTMLElement | null)?.blur();
      if (where === "line") toggle(el).focus();
      finish(true);
      await settle();
      expect(items(el)).toContain("lives in Lisbon (undone)");
      expect(document.activeElement).toBe(where === "outside" ? outside : toggle(el));
    }
  } finally {
    outside.remove();
  }
});

test("an Undo that fails says so and can be tried again", async () => {
  let ok = false;
  const calls: string[] = [];
  const el = await draw(turn(MIXED), { memoryActions: { undo: async (id) => { calls.push(id); return ok; } } });
  toggle(el).click();
  el.querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
  await settle();
  expect(el.querySelector(".feed-act-error")?.textContent).toBe("Could not undo. Try again.");
  expect(document.activeElement).toBe(el.querySelector(".feed-act-undo"));
  ok = true;
  el.querySelector<HTMLButtonElement>(".feed-act-undo")!.click();
  await settle();
  expect(calls).toEqual([CITY, CITY]);
  expect(items(el)).toContain("lives in Lisbon (undone)");
});

test("with openFact a recalled or remembered fact is a control that opens it", async () => {
  const opened: string[] = [];
  const el = await draw(turn([...MIXED, { kind: "forgot" }]), { memoryActions: { openFact: (id) => opened.push(id) } });
  toggle(el).click();
  const facts = [...el.querySelectorAll<HTMLButtonElement>(".feed-act-fact")];
  expect(facts.map((b) => b.textContent)).toEqual(["likes oolong tea", "takes oat milk", "lives in Lisbon"]);
  facts[2]!.click();
  expect(opened).toEqual([CITY]);
});

test("in History the line and the Forget controls are one tab stop; the arrow keys move along them", async () => {
  const el = await draw(turn(MIXED), {
    rowActions: (m) => (m.role === "engine"
      ? buildMessageActions({ message: m, now: NOW, clock: () => NOW, onAsk: () => undefined, onCancel: () => undefined, onConfirm: () => undefined })
      : undefined),
  });
  const row = el.querySelector<HTMLElement>('.feed-row[data-key="e1"]')!;
  const tabbable = [...row.querySelectorAll<HTMLElement>("button")].filter((b) => b.tabIndex >= 0);
  expect(tabbable).toEqual([toggle(el)]);
  toggle(el).focus();
  const right = (): void => { document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }) as unknown as Event); };
  right();
  expect(document.activeElement).toBe(row.querySelector(".msg-forget"));
  right();
  expect(document.activeElement).toBe(row.querySelector(".msg-forget-day"));
  right();
  expect(document.activeElement).toBe(toggle(el));
});

test("an open list adds no tab stops: its facts and Undo join the line's arrow keys, with the row's Forget controls", async () => {
  const deps: ActionLineDeps = { undo: async () => true, openFact: () => undefined };
  const keys = (row: HTMLElement, key: string, n: number): string[] => {
    const seen: string[] = [];
    for (let i = 0; i < n; i++) {
      document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event);
      const a = document.activeElement as HTMLElement;
      seen.push(row.contains(a) ? `${a.className}:${a.textContent}` : "outside");
    }
    return seen;
  };
  // Palette: no row controls.
  const el = await draw(turn([MIXED[0]!, MIXED[2]!]), { memoryActions: deps });
  toggle(el).click();
  const row = el.querySelector<HTMLElement>('.feed-row[data-key="e1"]')!;
  expect([...row.querySelectorAll<HTMLElement>("button")].filter((b) => b.tabIndex >= 0)).toEqual([toggle(el)]);
  toggle(el).focus();
  expect(keys(row, "ArrowDown", 4)).toEqual([
    "feed-act-fact:likes oolong tea",
    "feed-act-fact:lives in Lisbon",
    "feed-act-undo:Undo",
    `feed-acts-toggle:${toggle(el).textContent}`,
  ]);
  expect(keys(row, "ArrowLeft", 1)).toEqual(["feed-act-undo:Undo"]);
  view?.dispose();
  scroller?.remove();
  // History: the row's Forget controls follow the list's controls.
  const hist = await draw(turn([MIXED[2]!]), {
    memoryActions: deps,
    rowActions: (m) => (m.role === "engine"
      ? buildMessageActions({ message: m, now: NOW, clock: () => NOW, onAsk: () => undefined, onCancel: () => undefined, onConfirm: () => undefined })
      : undefined),
  });
  toggle(hist).click();
  const hrow = hist.querySelector<HTMLElement>('.feed-row[data-key="e1"]')!;
  expect([...hrow.querySelectorAll<HTMLElement>("button")].filter((b) => b.tabIndex >= 0)).toEqual([toggle(hist)]);
  toggle(hist).focus();
  expect(keys(hrow, "ArrowRight", 5).map((s) => s.split(":")[0]!.split(" ").pop())).toEqual(["feed-act-fact", "feed-act-undo", "msg-forget", "msg-forget-day", "feed-acts-toggle"]);
});

test("actions that arrive with a later read of a loaded reply are drawn", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  scroller = el;
  const conv = fakeConversation(turn());
  view = attachFeedView({ scroller: el, feed: createConversationFeed({ loadPage: conv.loadPage }), now: () => NOW });
  await view.refresh();
  expect(el.querySelector(".feed-acts")).toBeNull();
  conv.all[1] = { ...conv.all[1]!, actions: MIXED };
  await view.refresh();
  expect(toggle(el).textContent).toBe("Recalled 2 facts · Remembered 1 fact");
});

test("the answer card shows the collapsed line only, from the stored reply", async () => {
  const conv = fakeConversation(turn(MIXED));
  const card = createCardFeed(conv.loadPage);
  const turns = await card.refresh();
  const host = document.createElement("div");
  renderConversation(host, turns!);
  const line = host.querySelector(".turn-acts")!;
  expect(line.textContent).toBe("Recalled 2 facts · Remembered 1 fact");
  expect(line.previousElementSibling?.textContent).toBe("Oolong, with oat milk.");
  expect(host.querySelector("button.feed-acts-toggle")).toBeNull();
  expect(host.textContent).not.toContain("lives in Lisbon");
});

test("the line's chevron is a disclosure: the same glyph, turned to point down when open (never a back arrow)", () => {
  const css = readFileSync(join(import.meta.dir, "feed.css"), "utf8");
  const rule = (selector: string): string => /\{([^}]*)\}/.exec(css.slice(css.indexOf(`${selector} {`)))?.[1] ?? "";
  expect(css).not.toContain("‹");
  expect(rule(".feed-acts-toggle::after")).toContain('content: "›"');
  expect(rule('.feed-acts-toggle[aria-expanded="true"]::after')).toContain("transform: rotate(90deg)");
  expect(rule('.feed-acts-toggle[aria-expanded="true"]::after')).not.toContain("content");
});
