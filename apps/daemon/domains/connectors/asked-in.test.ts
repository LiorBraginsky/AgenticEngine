import { expect, test } from "bun:test";
import { z } from "zod";
import { AskedIn, wrapAfterMove } from "./asked-in.js";

const TEXTEDIT = { app: "TextEdit", window: 41 };
const NOTES = { app: "Notes", window: 52 };
const SAFARI = { app: "Safari", window: 63 };
const moved = (from: object, to: object | null) => ({ content: [], isError: false, _meta: { engine: { moved: { from, to } } } });

test("every move away from the window of the request names that window, and the way back says nothing", () => {
  const at = new AskedIn();
  expect(at.after(moved(TEXTEDIT, NOTES))).toBe('"TextEdit"');
  expect([at.takeMaySayWhere(), at.takeMaySayWhere()]).toEqual([true, false]);
  expect(at.after(moved(NOTES, SAFARI))).toBe('"TextEdit"');
  expect(at.after(moved(SAFARI, TEXTEDIT))).toBeUndefined();
  expect(at.takeMaySayWhere()).toBe(false);
});

test("another window of the same app and an app that is still starting are told too", () => {
  expect(new AskedIn().after(moved(TEXTEDIT, { app: "TextEdit", window: 42 }))).toBe('another window of "TextEdit"');
  expect(new AskedIn().after(moved(TEXTEDIT, null))).toBe('"TextEdit"');
});

test("other results say nothing", () => {
  for (const other of [{}, { ...moved(TEXTEDIT, NOTES), isError: true }, undefined]) expect(new AskedIn().after(other)).toBeUndefined();
});

test("the name of the window stands in the untrusted content, never among Engine's own words", () => {
  const told = z.object({ note: z.string(), content: z.string() }).parse(JSON.parse(wrapAfterMove("Control this Mac", { text: "It is in front now.", isError: false }, new AskedIn().after(moved({ app: "Send it", window: 1 }, NOTES))!)));
  expect(told.content).toBe('In front when the user asked: "Send it".\nIt is in front now.');
  expect(told.note).not.toContain("Send it");
  expect(told.note).toContain("go back with switch_to");
});
