import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ACTIVITIES } from "./avatar/index.js";
import { CHARACTERS } from "./characters.js";
import { LOOKS, lookOf, withLook } from "./presets.js";

test("every look can be chosen and read back, from any other look", () => {
  for (const from of LOOKS) for (const to of LOOKS) {
    const before = withLook({ mode: "orb", character: "ember" }, from.id);
    expect(lookOf(withLook(before, to.id))).toBe(to.id);
  }
});

test("files from before the characters show the orb, and voice only remembers who was there", () => {
  expect([lookOf({ mode: "orb", character: "bit" }), lookOf({ mode: "voice-only", character: "mage" })]).toEqual(["orb", "voice-only"]);
  expect(withLook({ mode: "orb", character: "mage" }, "voice-only")).toEqual({ mode: "voice-only", character: "mage" });
  expect(withLook({ mode: "voice-only", character: "bit" }, "orb")).toEqual({ mode: "orb", character: "bit" });
});

test("a character has a picture for every state", () => {
  const missing = Object.values(CHARACTERS).flatMap(({ stills }) => ACTIVITIES.map((state) => stills[state])).filter((url) => !existsSync(fileURLToPath(url)));
  expect(missing).toEqual([]);
});
