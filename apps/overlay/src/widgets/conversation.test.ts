import { test, expect, describe } from "bun:test";
import { appendTurn, ConversationLog, MAX_VISIBLE_TURNS, renderConversation, type Turn } from "./conversation.js";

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

describe("ConversationLog", () => {
  test("prompt from the loader becomes a turn when the text answer arrives", () => {
    const log = new ConversationLog();
    log.requestSent("hello");
    expect(log.turns).toEqual([]);
    expect(log.textShown("hi!")).toEqual([
      { role: "user", text: "hello" },
      { role: "engine", text: "hi!" },
    ]);
  });

  test("a picker reply keeps its prompt in the thread", () => {
    const log = new ConversationLog();
    log.requestSent("pick a colour");
    log.pickerShown();
    log.requestSent("why that one?");
    log.textShown("It matches your theme.");
    expect(log.turns.map((t) => t.text)).toEqual(["pick a colour", "why that one?", "It matches your theme."]);
  });

  test("picker outcome (choice or cancel) is recorded as the user's turn", () => {
    const log = new ConversationLog();
    log.requestSent("pick a colour");
    log.pickerShown();
    log.pickerSettled({ label: "Ocean" });
    log.requestSent("again");
    log.pickerShown();
    log.pickerSettled("cancelled");
    expect(log.turns.map((t) => `${t.role}:${t.text}`)).toEqual([
      "user:pick a colour",
      "user:Chose “Ocean”",
      "user:again",
      "user:Cancelled the choice",
    ]);
  });

  test("a picker settles once: Esc after a pick records nothing more", () => {
    const log = new ConversationLog();
    log.requestSent("pick");
    log.pickerShown();
    log.pickerSettled({ label: "Ocean" });
    log.pickerSettled("cancelled");
    expect(log.turns.map((t) => t.text)).toEqual(["pick", "Chose “Ocean”"]);
  });

  test("a reply-less request does not leak its prompt into the next turn", () => {
    const log = new ConversationLog();
    log.requestSent("lost");
    log.requestSent("kept");
    log.textShown("ok");
    expect(log.turns.map((t) => t.text)).toEqual(["kept", "ok"]);
  });

  test("non-string prompt is ignored; reset clears everything", () => {
    const log = new ConversationLog();
    log.requestSent({ evil: true });
    log.textShown("a");
    expect(log.turns).toEqual([{ role: "engine", text: "a" }]);
    log.requestSent("x");
    log.reset();
    log.textShown("b");
    expect(log.turns).toEqual([{ role: "engine", text: "b" }]);
  });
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
