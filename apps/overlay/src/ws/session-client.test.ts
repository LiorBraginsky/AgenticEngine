import { test, expect } from "bun:test";
import { parseEnvelope } from "@agentic/protocol";
import { buildSessionStart } from "./session-client.js";

test("buildSessionStart produces a valid frozen-contract session_start (trigger:user)", () => {
  const { msg } = buildSessionStart("hello");
  const parsed = parseEnvelope(msg);
  expect(parsed.kind).toBe("ok");
  expect(msg.type).toBe("session_start");
  expect(msg.trigger).toBe("user");
  expect(msg.text).toBe("hello");
  expect(typeof msg.client_session_id).toBe("string");
});

test("going on after a card sends no words of the user", () => {
  const { msg } = buildSessionStart(undefined);
  expect(msg.trigger).toBe("external");
  expect("text" in msg).toBe(false);
});

test("buildSessionStart sends no thread_id: the daemon continues its one conversation", () => {
  const { msg } = buildSessionStart("hello");
  expect(msg.thread_id).toBeUndefined();
});

test("buildSessionStart can say that the words are the app's, not the person's", () => {
  expect(buildSessionStart("“Compare apps”?", "external").msg.trigger).toBe("external");
});
