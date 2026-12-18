import { test, expect } from "bun:test";
import { MAX_VISIBLE_TURNS, renderConversation, type Turn } from "./conversation.js";

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}

const thread: Turn[] = [
  { role: "user", text: "what's 2+2" },
  { role: "engine", text: "4" },
  { role: "user", text: "and times 3?" },
  { role: "engine", text: "12" },
];

test("renders every turn in order with its role, inside the text card scroll container", () => {
  const host = makeHost();
  renderConversation(host, thread);
  const turns = [...host.querySelectorAll(".text-reply-card .text-reply-content .turn")];
  expect(turns.map((t) => t.textContent)).toEqual(["what's 2+2", "4", "and times 3?", "12"]);
  expect(turns.map((t) => t.className.includes("turn-user"))).toEqual([true, false, true, false]);
});

test("earlier turns are dimmed, the latest exchange is not", () => {
  const host = makeHost();
  renderConversation(host, thread);
  const past = [...host.querySelectorAll(".turn-past")].map((t) => t.textContent);
  expect(past).toEqual(["what's 2+2", "4"]);
});

test("caps the visible turns", () => {
  const host = makeHost();
  const many: Turn[] = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "engine" : "user", text: `t${i}` }));
  renderConversation(host, many);
  const turns = host.querySelectorAll(".turn");
  expect(turns.length).toBe(MAX_VISIBLE_TURNS);
  expect(turns[turns.length - 1]!.textContent).toBe("t19");
});

test("close fires onDismiss; content is text, not HTML", () => {
  const host = makeHost();
  let dismissed = false;
  renderConversation(host, [{ role: "engine", text: "<img src=x onerror=1>" }], () => { dismissed = true; });
  expect(host.querySelector("img")).toBeNull();
  host.querySelector<HTMLButtonElement>(".cp-close")!.click();
  expect(dismissed).toBe(true);
});

test("the card has a header row naming the Engine, and a labelled close button", () => {
  const host = makeHost();
  renderConversation(host, thread, () => {});
  expect(host.querySelector(".card-head .card-name")!.textContent).toBe("Engine");
  expect(host.querySelector(".cp-close")!.getAttribute("aria-label")).toBe("Close");
});

test("re-render replaces the card", () => {
  const host = makeHost();
  renderConversation(host, thread);
  renderConversation(host, thread.slice(0, 2));
  expect(host.querySelectorAll(".conversation-card").length).toBe(1);
  expect(host.querySelectorAll(".turn").length).toBe(2);
});

test("several answers to one prompt keep that prompt bright", () => {
  const host = makeHost();
  renderConversation(host, [
    { role: "user", text: "old" },
    { role: "engine", text: "old answer" },
    { role: "user", text: "Q" },
    { role: "engine", text: "part 1" },
    { role: "engine", text: "part 2" },
  ]);
  const past = [...host.querySelectorAll(".turn-past")].map((t) => t.textContent);
  expect(past).toEqual(["old", "old answer"]);
});

test("with no prompt in view, only the newest answer stays bright", () => {
  const host = makeHost();
  renderConversation(host, [
    { role: "engine", text: "a" },
    { role: "engine", text: "b" },
    { role: "engine", text: "c" },
  ]);
  expect([...host.querySelectorAll(".turn-past")].map((t) => t.textContent)).toEqual(["a", "b"]);
});

test("the list returns to its newest turn when the window caps its height after the render", () => {
  const g = globalThis as { ResizeObserver?: unknown };
  const before = g.ResizeObserver;
  const observers: { fire: () => void; target: Element | undefined; off: boolean }[] = [];
  g.ResizeObserver = class {
    private readonly entry: (typeof observers)[number];
    constructor(cb: () => void) {
      this.entry = { fire: cb, target: undefined, off: false };
      observers.push(this.entry);
    }
    observe(el: Element): void { this.entry.target = el; }
    disconnect(): void { this.entry.off = true; }
  };
  try {
    const host = document.createElement("div");
    renderConversation(host, [{ role: "user", text: "q" }, { role: "engine", text: "a" }]);
    const list = host.querySelector(".conversation") as HTMLElement;
    Object.defineProperty(list, "scrollHeight", { value: 900, configurable: true });
    list.scrollTop = 0;
    expect(observers[0]!.target).toBe(list);
    observers[0]!.fire();
    expect(list.scrollTop).toBe(900);
    // The next card watches its own list only.
    renderConversation(host, [{ role: "engine", text: "b" }]);
    expect(observers[0]!.off).toBe(true);
    expect(observers).toHaveLength(2);
  } finally {
    g.ResizeObserver = before;
  }
});
