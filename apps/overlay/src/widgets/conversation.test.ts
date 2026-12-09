import { test, expect } from "bun:test";
import { appendTurn, MAX_VISIBLE_TURNS, renderConversation, type Turn } from "./conversation.js";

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

test("re-render replaces the card", () => {
  const host = makeHost();
  renderConversation(host, thread);
  renderConversation(host, thread.slice(0, 2));
  expect(host.querySelectorAll(".conversation-card").length).toBe(1);
  expect(host.querySelectorAll(".turn").length).toBe(2);
});

test("appendTurn trims and skips empty text", () => {
  expect(appendTurn([], "user", "  hi  ")).toEqual([{ role: "user", text: "hi" }]);
  expect(appendTurn([], "engine", "   ")).toEqual([]);
});
