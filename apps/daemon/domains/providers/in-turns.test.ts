import { expect, test } from "bun:test";
import { inTurns } from "./in-turns.js";

const user = (content: string) => ({ role: "user" as const, content });
const engine = (content: string) => ({ role: "assistant" as const, content });

test("roles take turns when Engine added its own message after a reply", () => {
  expect(inTurns([user("hi"), engine("hello"), engine("The report is ready."), user("open it")])).toStrictEqual([user("hi"), engine("hello\n\nThe report is ready."), user("open it")]);
});

test("a conversation that Engine began still starts with a user message", () => {
  const turns = inTurns([engine("The report is ready."), user("open it")]);
  expect(turns.map((t) => t.role)).toStrictEqual(["user", "assistant", "user"]);
  expect(turns[1]).toStrictEqual(engine("The report is ready."));
});

test("a message that was never answered goes with the next one, so two user messages never stand in a row", () => {
  expect(inTurns([user("hi"), engine("hello"), user("open it"), user("are you there?")])).toStrictEqual([user("hi"), engine("hello"), user("open it\n\nare you there?")]);
});
