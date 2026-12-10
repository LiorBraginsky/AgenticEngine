import { expect, test } from "bun:test";
import { micStateFor, parseMicState } from "./mic-state.js";

test("the mic is live only while voice listens, hears, thinks or speaks; mute wins", () => {
  expect(micStateFor("idle", false)).toBe("off");
  expect(micStateFor("loading", false)).toBe("off");
  expect(micStateFor("error", false)).toBe("off");
  for (const s of ["listening", "hearing", "thinking", "speaking"] as const) expect(micStateFor(s, false)).toBe("live");
  expect(micStateFor("listening", true)).toBe("muted");
  expect(micStateFor("muted", false)).toBe("muted");
  expect(micStateFor("idle", true)).toBe("muted");
});

test("payloads are allowlisted", () => {
  expect(parseMicState({ state: "live" })).toBe("live");
  expect(parseMicState({ state: "on" })).toBeUndefined();
  expect(parseMicState("live")).toBeUndefined();
  expect(parseMicState(null)).toBeUndefined();
});
