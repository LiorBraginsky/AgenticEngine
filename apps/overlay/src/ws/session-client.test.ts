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

test("buildSessionStart sends no thread_id: the daemon continues its one conversation", () => {
  const { msg } = buildSessionStart("hello");
  expect(msg.thread_id).toBeUndefined();
});
