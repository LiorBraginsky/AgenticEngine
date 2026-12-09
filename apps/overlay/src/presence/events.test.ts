import { test, expect } from "bun:test";
import { parsePresenceEvent } from "./events.js";

test("accepts known presence events only", () => {
  expect(parsePresenceEvent({ type: "speak-start" })).toEqual({ type: "speak-start" });
  expect(parsePresenceEvent({ type: "speak-start", extra: 1 })).toEqual({ type: "speak-start" });
  expect(parsePresenceEvent({ type: "explode" })).toBeUndefined();
  expect(parsePresenceEvent("speak-start")).toBeUndefined();
  expect(parsePresenceEvent(null)).toBeUndefined();
  expect(parsePresenceEvent({ type: 3 })).toBeUndefined();
});
