/** POST /memory/forget body: a fact, one message or one day. There is no whole-thread target. */
import { expect, test } from "bun:test";
import { ForgetRequest } from "./memory.js";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

test("a thread target is refused, with or without a thread id", () => {
  expect(ForgetRequest.safeParse({ target_type: "thread", thread_id: ID }).success).toBe(false);
  expect(ForgetRequest.safeParse({ target_type: "thread" }).success).toBe(false);
});

test("a fact, a message and a day are accepted", () => {
  expect(ForgetRequest.safeParse({ target_type: "fact", fact_id: ID }).success).toBe(true);
  expect(ForgetRequest.safeParse({ target_type: "message", message_id: ID }).success).toBe(true);
  expect(ForgetRequest.safeParse({ target_type: "day", from: 1000, to: 2000 }).success).toBe(true);
});
