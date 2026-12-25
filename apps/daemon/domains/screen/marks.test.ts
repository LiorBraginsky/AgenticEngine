import { expect, test } from "bun:test";
import { takeMarks } from "./marks.js";

test("a mark names one block or several parts of one block, and never reaches the user", () => {
  expect(takeMarks("⟦s3⟧ This is the balance. ⟦s4, s5⟧ These are the cards.")).toEqual({
    text: "This is the balance. These are the cards.",
    blocks: [[3], [4, 5]],
  });
  expect(takeMarks("Press Send ⟦s12⟧.")).toEqual({ text: "Press Send.", blocks: [[12]] });
  expect(takeMarks("- ⟦s1⟧ one\n- two")).toEqual({ text: "- one\n- two", blocks: [[1]] });
});

test("text without marks stays as it is, memory marks included", () => {
  for (const text of ["Two  spaces , here", "You like tea ⟦2⟧", ""]) expect(takeMarks(text)).toEqual({ text, blocks: [] });
});

test("a mark cut off at the end is not shown", () => {
  expect(takeMarks("This is it. ⟦s1")).toEqual({ text: "This is it.", blocks: [] });
});
