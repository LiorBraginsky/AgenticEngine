import { test, expect } from "bun:test";
import {
  DEFAULT_PRESENCE,
  FIRST_RUN_KEY,
  PRESENCE_KEY,
  getPresencePref,
  isOnboarded,
  markOnboarded,
  parsePresencePref,
  setPresencePref,
  type KeyValueStore,
} from "./prefs.js";

function memStore(init: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...init };
  return {
    data,
    getItem: (k) => (k in data ? (data[k] ?? null) : null),
    setItem: (k, v) => { data[k] = v; },
  };
}

test("missing pref → default orb", () => {
  expect(getPresencePref(memStore())).toEqual(DEFAULT_PRESENCE);
});

test("round-trips a valid pref", () => {
  const s = memStore();
  setPresencePref(s, { mode: "voice-only", character: "bit" });
  expect(getPresencePref(s)).toEqual({ mode: "voice-only", character: "bit" });
});

test("a stored character look (removed 2026-12-11) reads as the orb", () => {
  const s = memStore();
  s.setItem(PRESENCE_KEY, JSON.stringify({ mode: "character", character: "bit" }));
  expect(getPresencePref(s)).toEqual({ mode: "orb", character: "bit" });
});

test("garbage in storage never escapes the allowlist", () => {
  expect(getPresencePref(memStore({ [PRESENCE_KEY]: "{not json" }))).toEqual(DEFAULT_PRESENCE);
  expect(getPresencePref(memStore({ [PRESENCE_KEY]: "42" }))).toEqual(DEFAULT_PRESENCE);
  expect(
    getPresencePref(memStore({ [PRESENCE_KEY]: JSON.stringify({ mode: "<img>", character: "bit" }) })),
  ).toEqual({ mode: "orb", character: "bit" });
  expect(parsePresencePref({ mode: "voice-only", character: "nope" })).toEqual({
    mode: "voice-only",
    character: "ember",
  });
});

test("first-run flag", () => {
  const s = memStore();
  expect(isOnboarded(s)).toBe(false);
  markOnboarded(s);
  expect(s.data[FIRST_RUN_KEY]).toBe("1");
  expect(isOnboarded(s)).toBe(true);
});
