import { expect, test } from "bun:test";
import { takeMarks, takeSpokenMarks } from "./marks.js";

test("a mark names one block or several parts of one block, and never reaches the user", () => {
  expect(takeMarks("{s3} This is the balance. {s4, s5} These are the cards.")).toEqual({
    text: "This is the balance. These are the cards.",
    blocks: [[3], [4, 5]],
  });
  expect(takeMarks("Press Send {s12}.")).toEqual({ text: "Press Send.", blocks: [[12]] });
  expect(takeMarks("- {s1} one\n- two")).toEqual({ text: "- one\n- two", blocks: [[1]] });
});

test("a mark with a wrong, missing or doubled bracket still frames its block", () => {
  for (const mark of ["{s12}", "⟦s12⟧", "⟦s12⟩", "⟦s12〛", "⟦s12]", "⟦s12>", "⟦s12⟦", "[s12]", "{{s12}}", "{ s12 }", "【s12】", "{s12", "{s12)", "(s12)", "<s12>"]) {
    expect(takeMarks(`Look: ${mark} Send is here.`)).toEqual({ text: "Look: Send is here.", blocks: [[12]] });
  }
  expect(takeMarks("⟦s1, 2⟩ Two parts. ⟦s3-s4⟩ And two more.")).toEqual({ text: "Two parts. And two more.", blocks: [[1, 2], [3, 4]] });
});

test("text without marks stays as it is, memory marks included", () => {
  for (const text of ["Two  spaces , here", "You like tea ⟦2⟧", "", "The set {a, b} and arr[0]", "Files (s and m) are here", "Use [strong] words", "Amazon S3 is storage"]) {
    expect(takeMarks(text)).toEqual({ text, blocks: [] });
  }
});

test("a mark cut between two pieces is shown in neither of them", () => {
  expect(takeMarks("This is it. {s1")).toEqual({ text: "This is it.", blocks: [[1]] });
  expect(takeMarks("This is it. {s")).toEqual({ text: "This is it.", blocks: [] });
  expect(takeMarks("This is it. ⟦")).toEqual({ text: "This is it.", blocks: [] });
  expect(takeMarks("2⟩ Here you send.")).toEqual({ text: "Here you send.", blocks: [] });
  expect(takeMarks("s13} Here you send.")).toEqual({ text: "Here you send.", blocks: [] });
});

test("in speech a bare id at the start counts as a mark when the window has such a part", () => {
  const known = (id: number) => id === 12;
  expect(takeSpokenMarks("s12 Here you send.", known)).toEqual({ text: "Here you send.", blocks: [[12]] });
  expect(takeSpokenMarks("s12: here you send. ", known)).toEqual({ text: "here you send. ", blocks: [[12]] });
  expect(takeSpokenMarks("s99 is a train.", known)).toEqual({ text: "s99 is a train.", blocks: [] });
  expect(takeSpokenMarks("{s3} Send.", known)).toEqual({ text: "Send.", blocks: [[3]] });
});
