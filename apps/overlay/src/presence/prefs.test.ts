import { test, expect } from "bun:test";
import {
  DEFAULT_PRESENCE,
  FIRST_RUN_KEY,
  PRESENCE_KEY,
  getPresencePref,
  isOnboarded,
  markOnboarded,
  nextPresencePref,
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
  setPresencePref(s, { mode: "character", character: "bit" });
  expect(getPresencePref(s)).toEqual({ mode: "character", character: "bit" });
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

test("quick toggle cycles orb → ember → bit → voice-only → orb", () => {
  let p = DEFAULT_PRESENCE;
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    p = nextPresencePref(p);
    seen.push(p.mode === "character" ? p.character : p.mode);
  }
  expect(seen).toEqual(["ember", "bit", "voice-only", "orb"]);
});

test("first-run flag", () => {
  const s = memStore();
  expect(isOnboarded(s)).toBe(false);
  markOnboarded(s);
  expect(s.data[FIRST_RUN_KEY]).toBe("1");
  expect(isOnboarded(s)).toBe(true);
});
