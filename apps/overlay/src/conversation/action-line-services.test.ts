import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationAction } from "@agentic/contracts";
import { createConversationFeed } from "./feed.js";
import { attachFeedView, type FeedView } from "./feed-view.js";
import { actionSummary, type ActionLineDeps } from "./action-line.js";
import { fakeConversation, type Msg } from "./fake-daemon.test-util.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const TEA = "11111111-1111-4111-8111-111111111111";
let scroller: HTMLElement | undefined;
let view: FeedView | undefined;
afterEach(() => { view?.dispose(); scroller?.remove(); view = undefined; scroller = undefined; });

const turn = (actions: ConversationAction[], input?: "voice" | "text"): Msg[] => [
  { id: "u1", role: "user", content: "find my notes", created_at: NOW - 2000, ...(input ? { input } : {}) },
  { id: "e1", role: "assistant", content: "Here they are.", created_at: NOW - 1000, actions },
];

async function draw(msgs: Msg[], memoryActions?: ActionLineDeps): Promise<HTMLElement> {
  const el = document.createElement("div");
  document.body.appendChild(el);
  scroller = el;
  const conv = fakeConversation(msgs);
  view = attachFeedView({ scroller: el, feed: createConversationFeed({ loadPage: conv.loadPage }), now: () => NOW, ...(memoryActions ? { memoryActions } : {}) });
  await view.refresh();
  return el;
}

const toggle = (el: HTMLElement): HTMLButtonElement => el.querySelector<HTMLButtonElement>(".feed-acts-toggle")!;
const heads = (el: HTMLElement): string[] => [...el.querySelectorAll(".feed-acts-head")].map((h) => h.textContent ?? "");
const items = (el: HTMLElement): string[] => [...el.querySelectorAll(".feed-act")].map((li) => li.textContent ?? "");

const ALL: ConversationAction[] = [
  { kind: "recalled", text: "likes oolong tea", fact_id: TEA },
  { kind: "connector", place: "Tracker", summary: "Used a read-only tool", count: 2 },
  { kind: "connector", place: "Tracker", summary: "Used a tool", link: "https://tracker.example/item/7" },
  { kind: "tool", place: "Memory", summary: "Searched memory" },
  { kind: "connector", place: "Mail", summary: "Used a tool", failed: true },
  { kind: "connector", place: "Notes", summary: "Used a tool", waiting: true },
];

test("collapsed: the new kinds join the line in the same style, counted with ×N", async () => {
  const el = await draw(turn(ALL));
  expect(toggle(el).textContent).toBe("Recalled 1 fact · Used Tracker ×3 · Searched memory · Waiting for approval: Notes · Could not use Mail");
  expect(actionSummary([{ kind: "tool", place: "Engine", summary: "Used a tool", count: 2 }])).toBe("Used a tool ×2");
  expect(actionSummary([{ kind: "forgot", count: 3 }])).toBe("Forgot 3 facts");
});

test("expanded: each place under its words, each record its summary; a line of services alone still opens", async () => {
  const el = await draw(turn(ALL.slice(1)));
  toggle(el).click();
  expect(heads(el)).toEqual(["Used Tracker ×3", "Waiting for approval: Notes", "Could not use Mail"]);
  expect(items(el)).toEqual(["Used a read-only tool ×2", "Used a tool", "Searched memory", "Used a tool", "Used a tool"]);
  expect(el.querySelector(".feed-act-failed")!.textContent).toBe("Used a tool");
  expect(el.querySelector(".feed-act-waiting")!.textContent).toBe("Used a tool");
});

test("an http(s) link opens through openLink; javascript:, file: and data: links are never controls", async () => {
  const opened: string[] = [];
  const bad = ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<b>x</b>", "not a url"];
  const el = await draw(
    turn([
      { kind: "connector", place: "Tracker", summary: "Used a read-only tool", link: "https://tracker.example/item/7" },
      ...bad.map((link, i) => ({ kind: "connector" as const, place: `P${i}`, summary: `S${i}`, link })),
    ]),
    { openLink: (url) => opened.push(url) },
  );
  toggle(el).click();
  const links = [...el.querySelectorAll<HTMLButtonElement>(".feed-act-link")];
  expect(links.map((b) => b.textContent)).toEqual(["Used a read-only tool"]);
  links[0]!.click();
  expect(opened).toEqual(["https://tracker.example/item/7"]);
  expect(el.querySelector(".feed-acts-list")!.innerHTML).not.toContain("javascript:");
  for (const i of [0, 1, 2, 3]) expect(items(el)).toContain(`S${i}`);
});

test("two different actions of Engine are both named", () => {
  const did = (summary: string): ConversationAction => ({ kind: "tool", place: "Engine", summary });
  expect(actionSummary([did("Looked at a task"), did("Stopped a task"), did("Looked at a task")])).toBe("Looked at a task ×2 · Stopped a task");
});

test("a connector's named actions say what was done, repeats joined, without the connector's name again and again", async () => {
  const did = (summary: string, count?: number): ConversationAction => ({ kind: "connector", place: "Control this Mac", summary, ...(count === undefined ? {} : { count }) });
  const el = await draw(turn([did("Read the window in front", 3), did("Typed text"), did("Pressed a button", 2), { kind: "connector", place: "Tracker", summary: "Used a tool" }]));
  expect(toggle(el).textContent).toBe("Read the window in front ×3 · Typed text · Pressed a button ×2 · Used Tracker");
  toggle(el).click();
  expect(items(el)).toEqual(["Read the window in front ×3", "Typed text", "Pressed a button ×2", "Used a tool"]);
  expect(heads(el)).toEqual(["Used Tracker"]);
});

test("a named action that failed or still waits never reads as done", async () => {
  const press: ConversationAction = { kind: "connector", place: "Control this Mac", summary: "Pressed a button" };
  const el = await draw(turn([{ ...press, failed: true, count: 2 }, { ...press, waiting: true }]));
  expect(toggle(el).textContent).toBe("Waiting for approval: Control this Mac · Could not use Control this Mac ×2");
  toggle(el).click();
  expect(items(el)).toEqual(["Pressed a button (waiting)", "Pressed a button ×2 (failed)"]);
});

test("one action of Engine says it once and has nothing to unfold; a failed one still opens", async () => {
  const started: ConversationAction = { kind: "tool", place: "Engine", summary: "Started a task" };
  const el = await draw(turn([started]));
  expect(el.querySelector(".feed-acts")!.textContent).toBe("Started a task");
  expect(el.querySelector(".feed-acts-toggle")).toBeNull();
  view?.dispose();
  scroller?.remove();
  const failed = await draw(turn([{ ...started, failed: true }]));
  expect(toggle(failed).textContent).toBe("Could not use Engine");
});

test("without openLink a link is plain text", async () => {
  const el = await draw(turn([{ kind: "connector", place: "Tracker", summary: "Used a read-only tool", link: "https://tracker.example/item/7" }]));
  toggle(el).click();
  expect(el.querySelector(".feed-act-link")).toBeNull();
  expect(items(el)).toEqual(["Used a read-only tool"]);
});

test("a spoken user message has a quiet mic mark labelled Spoken beside its time; a typed one has none", async () => {
  const spoken = await draw(turn([{ kind: "tool", place: "Memory", summary: "Searched memory" }], "voice"));
  const mark = spoken.querySelector<HTMLElement>('.feed-row[data-key="u1"] .feed-time .feed-spoken')!;
  expect(mark.getAttribute("role")).toBe("img");
  expect(mark.getAttribute("aria-label")).toBe("Spoken");
  expect(mark.querySelector("svg")).not.toBeNull();
  expect(spoken.querySelectorAll(".feed-spoken").length).toBe(1);
  view?.dispose();
  scroller?.remove();
  const typed = await draw(turn([{ kind: "tool", place: "Memory", summary: "Searched memory" }], "text"));
  expect(typed.querySelector(".feed-spoken")).toBeNull();
});

test("expanded: a service's records are indented plain items under its heading, never more headings", async () => {
  const el = await draw(turn([{ kind: "connector", place: "Maps", summary: "Used a read-only tool", count: 2 }, { kind: "connector", place: "Maps", summary: "Used a tool" }]));
  toggle(el).click();
  const group = el.querySelector(".feed-acts-group")!;
  expect([...group.querySelectorAll(".feed-acts-head")].map((h) => h.textContent)).toEqual(["Used Maps ×3"]);
  const list = group.querySelector(".feed-acts-services")!;
  expect([...list.querySelectorAll(".feed-act-service")].map((li) => li.textContent)).toEqual(["Used a read-only tool ×2", "Used a tool"]);
  const css = readFileSync(join(import.meta.dir, "feed.css"), "utf8");
  const rule = (selector: string): string => /\{([^}]*)\}/.exec(css.slice(css.indexOf(`${selector} {`)))?.[1] ?? "";
  expect(rule(".feed-acts-services")).toContain("padding-left: var(--ds-space-2)");
  expect(rule(".feed-act-service")).toContain("font-weight: 400");
  expect(rule(".feed-act-service")).toContain("color: var(--ds-text)");
});

test("the spoken mark uses the secondary text colour, so it shows in both themes", () => {
  const css = readFileSync(join(import.meta.dir, "feed.css"), "utf8");
  const rule = /\.feed-spoken \{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(rule).toContain("color: var(--ds-text-2)");
});
