import { expect, test } from "bun:test";
import { normalizeWords, similarity } from "./similarity.js";

test("case, punctuation and apostrophes do not count", () => {
  expect(normalizeWords("Привіт, як тебе звати?")).toEqual(["привіт", "як", "тебе", "звати"]);
  expect(similarity("Hello, what's your name?", "hello what’s your name")).toBe(1);
  expect(similarity("п'ять", "пʼять")).toBe(1);
});

test("one wrong word in four is 0.75; nothing heard is 0; other language is ~0", () => {
  expect(similarity("one two three four", "one two tree four")).toBe(0.75);
  expect(similarity("one two three four", "")).toBe(0);
  expect(similarity("Привіт, як тебе звати", "hello what is your name")).toBe(0);
});

test("never below 0, even when much more was heard", () => {
  expect(similarity("yes", "no no no no")).toBe(0);
  expect(similarity("", "")).toBe(1);
});
