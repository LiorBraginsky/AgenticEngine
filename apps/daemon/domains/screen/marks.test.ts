import { expect, test } from "bun:test";
import { settleMarks, takeMarks } from "./marks.js";

const KNOWN = new Set([1, 2, 3, 4, 5, 12, 13]);
const take = (raw: string) => takeMarks(raw, KNOWN);

test("a mark names one block or several parts of one block, and never reaches the user", () => {
  expect(take("{s3} This is the balance. {s4, s5} These are the cards.")).toEqual({
    text: "This is the balance. These are the cards.",
    blocks: [[3], [4, 5]],
  });
  expect(take("Press Send {s12}.")).toEqual({ text: "Press Send.", blocks: [[12]] });
  expect(take("Look here.{s12} Then wait.")).toEqual({ text: "Look here. Then wait.", blocks: [[12]] });
  expect(take("⟦s1⟧⟦s2⟩ Two.")).toEqual({ text: "Two.", blocks: [[1], [2]] });
  expect(take("{s1}{s2} Two.")).toEqual({ text: "Two.", blocks: [[1], [2]] });
  expect(take("Press {s1}, {s2} and {s3}.").text).toBe("Press, and.");
  expect(take("Here. {12, 13} Two.")).toEqual({ text: "Here. Two.", blocks: [[12, 13]] });
  expect(take("{s99} Nothing.")).toEqual({ text: "Nothing.", blocks: [[99]] });
});

test("only the space around a mark changes: lists and code keep their shape", () => {
  expect(take("- {s1} one\n  - two  spaces\n    - {s2} three")).toEqual({ text: "- one\n  - two  spaces\n    - three", blocks: [[1], [2]] });
  expect(take("{s1} Run it:\n```\nif x:\n    print(s1, {s2})\n```")).toEqual({ text: "Run it:\n```\nif x:\n    print(s1, {s2})\n```", blocks: [[1]] });
});

const BROKEN = [
  ...["{s12}", "{{s12}}", "{ s12 }", "{s12", "{s12)", "{S12}", "{#s12}", "{id: s12}", '{"s12"}', "{s12.}", "**{s12}**", "`{s12}`", "*[s12]*"],
  ...["⟦s12⟧", "⟦s12⟩", "⟦s12〛", "⟦s12]", "⟦s12>", "⟦s12⟦", "⟦s12", "⟪s12⟫", "【s12】", "《s12》", "「s12」", "[s12]", "(s12)", "<s12>"],
];

test("a mark written wrong still frames its block and is hidden", () => {
  for (const mark of BROKEN) expect({ mark, ...take(`Look: ${mark} Send is here.`) }).toEqual({ mark, text: "Look: Send is here.", blocks: [[12]] });
  for (const mark of ["{s12 and s13}", "{s12/s13}", "{s12、s13}", "{s12, 13}", "⟦s12-s13⟩"]) expect({ mark, ...take(`${mark} Two parts.`) }).toEqual({ mark, text: "Two parts.", blocks: [[12, 13]] });
  expect(take("s12: here you send. s13 Here you wait.")).toEqual({ text: "here you send. Here you wait.", blocks: [[12], [13]] });
});

const PLAIN = [
  ...["Two  spaces , here", "You like tea ⟦2⟧", "", "The set {a, b} and arr[0]", "Files (s and m) are here", "Use [strong] words", "Amazon S3 is storage", "Press {", "12} ok"],
  ...["def f(s1, s2):\n    if len(s1) != len(s2):\n        return False", "arr[s1] = 3", "[s1 + s2]", "Galaxy (s24) phone", "Bucket [s30] is", "Series [s01e02]", "s99 is a train.", "x^{2} + y^{12} and 10^{3}", "a{2,3}", "Set {1, 2, 3} has", "{Item 12}", "{a:1}", "It costs {70} now"],
];

test("text that only looks like a mark stays as it is", () => {
  for (const text of PLAIN) expect(take(text)).toEqual({ text, blocks: [] });
});

test("without a window only marks in brackets nobody types are taken out, so old answers are cleaned and code is not", () => {
  expect(takeMarks("⟦s12⟩ Here you send. ⟦s3⟧ And wait.").text).toBe("Here you send. And wait.");
  for (const text of [...PLAIN, 'f"{s1} {s2}"', "Bucket [s3] is", "List<s1>", "s1 is a name.", "Write `like ⟦s1⟩ this`"]) expect(takeMarks(text)).toEqual({ text, blocks: [] });
});

test("a mark that is cut off at the end is not shown", () => {
  expect(take("This is it. {s1")).toEqual({ text: "This is it.", blocks: [[1]] });
  expect(take("This is it. {s").text.trim()).toBe("This is it.");
  expect(take("This is it. ⟦").text.trim()).toBe("This is it.");
});

test("a long answer without marks takes no long time", () => {
  const started = performance.now();
  for (const piece of ["{", "⟦", "⟦s", "s1 ", " ", "(s1,", "`", "{s1 a1 "]) settleMarks(piece.repeat(8_000), KNOWN);
  expect(performance.now() - started).toBeLessThan(3_000);
});
