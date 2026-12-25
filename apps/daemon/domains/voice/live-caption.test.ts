import { expect, test } from "bun:test";
import { LiveCaption, splitWords } from "./live-caption.js";

test("a word heard the same twice stays, whatever the next guess says", () => {
  const c = new LiveCaption();
  c.hear("Engine opens the", "en", "");
  expect(c.hear("Engine opens a door", "en", "")).toEqual({ text: "Engine opens a", draft: 1 });
  expect(c.hear("And jinn opens a door now", "en", "").text).toStartWith("Engine opens");
});

test("case and punctuation do not make a word unsure", () => {
  const c = new LiveCaption();
  c.hear("Today, the only", "en", "");
  expect(c.hear("today the only insects", "en", "")).toEqual({ text: "today the only", draft: 0 });
});

test("a draft in another language waits until it is confirmed", () => {
  const c = new LiveCaption();
  expect(c.hear("one two three", "en", "uk")).toEqual({ text: "", draft: 0 });
  expect(c.hear("one two three four", "en", "uk")).toEqual({ text: "one two three", draft: 0 });
  expect(c.lang).toBe("en");
  expect(c.hear("one two three four five six", "en", "uk")).toEqual({ text: "one two three four five", draft: 4 });
});

test("closing a window keeps the sure words and adds the rest; a pause's text replaces everything", () => {
  const c = new LiveCaption();
  c.startWith("Before.");
  c.hear("one two three", "en", "");
  c.hear("one two four", "en", "");
  expect(c.close("won two four five", "en")).toEqual({ text: "Before. one two four five", draft: 0 });
  expect(c.hear("six seven", "en", "")).toEqual({ text: "Before. one two four five six", draft: 3 });
  expect(c.replace("Before one, two, four, five, six.", "en")).toEqual({ text: "Before one, two, four, five, six.", draft: 0 });
});

test("a new phrase starts empty and without a language", () => {
  const c = new LiveCaption();
  c.close("one", "en");
  c.reset();
  expect(c.lang).toBeUndefined();
  expect(c.hear("дві три", "uk", "")).toEqual({ text: "дві", draft: 3 });
});

test("words are found in languages written without spaces, and no character is lost", () => {
  for (const text of ["今日は天気がいいです。", "Пам'ятайте, що «це» — не все…", "  a  b "]) expect(splitWords(text).join("")).toBe(text);
  expect(splitWords("今日は天気がいいです。").length).toBeGreaterThan(2);
});
