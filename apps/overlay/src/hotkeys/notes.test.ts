import { expect, test } from "bun:test";
import { parseHotkeyNotes } from "./notes.js";

test("in use: no note; taken or invalid: a plain sentence", () => {
  expect(
    parseHotkeyNotes({
      palette: null,
      voice: { accelerator: "Alt+Shift+Space", problem: "taken" },
    }),
  ).toEqual({ voice: "⌥⇧Space is used by another app or by macOS. Pick another." });
  expect(parseHotkeyNotes({ palette: { accelerator: "Alt+Ä", problem: "invalid" } })).toEqual({
    palette: "⌥Ä can't be used as a shortcut.",
  });
});

test("anything malformed is ignored", () => {
  expect(parseHotkeyNotes(undefined)).toEqual({});
  expect(parseHotkeyNotes({ voice: "taken", palette: { accelerator: 1, problem: "taken" }, other: null })).toEqual({});
});
