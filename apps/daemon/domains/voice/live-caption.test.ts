import { expect, test } from "bun:test";
import { LiveCaption, splitWords } from "./live-caption.js";

test("a word heard the same twice stays, whatever the next guess says", () => {
  const c = new LiveCaption();
  c.hear("Engine opens the", "en", "");
  expect(c.hear("Engine opens a door", "en", "")).toEqual({ text: "Engine opens a", draft: 1 });
  expect(c.hear("And jinn opens the big door now", "en", "")).toEqual({ text: "Engine opens the big door", draft: 12 });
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
  expect(c.replace("One, two, four, five, six.", "en", false)).toEqual({ text: "Before. One, two, four, five, six.", draft: 0 });
  expect(c.replace("Before one, two, four, five, six.", "en", true)).toEqual({ text: "Before one, two, four, five, six.", draft: 0 });
});

test("words confirmed up to the end of a guess keep the space before what comes next", () => {
  const c = new LiveCaption();
  c.hear("one two", "en", "");
  expect(c.hear("one two", "en", "").text).toBe("one two");
  expect(c.hear("one two three", "en", "").text).toBe("one two");
  expect(c.hear("one two three four", "en", "").text).toBe("one two three");
  expect(c.close("one two three four five", "en").text).toBe("one two three four five");
});

test("a guess that joins or splits a sure word neither repeats nor loses what follows", () => {
  const c = new LiveCaption();
  c.hear("a lot of", "en", "");
  c.hear("a lot of", "en", "");
  expect(c.close("alot of people", "en").text).toBe("a lot of people");
});

test("a changed last sure word does not send the next words to its other places in the phrase", () => {
  const says = (...guesses: string[]) => {
    const c = new LiveCaption();
    for (const g of guesses.slice(0, -1)) c.hear(g, "en", "");
    return c.close(guesses.at(-1)!, "en").text;
  };
  expect(says("I want to go to", "I want to go to the", "I want to go into the shop today")).toBe("I want to go to the shop today");
  expect(says("turn on the", "turn on the", "turn on a light in the kitchen")).toBe("turn on the light in the kitchen");
  expect(says("the cat and the", "the cat and the dog", "the cat and a dog is sleeping")).toBe("the cat and the dog is sleeping");
  expect(says("okay", "okay so", "yes that's okay so")).toBe("okay so");
  expect(says("I think", "I think that", "well I think that works")).toBe("I think that works");
  expect(says("no no no", "no no no no", "no no no no no")).toBe("no no no no no");
});

test("a pause corrects the phrase's language, and silence does not choose one", () => {
  const c = new LiveCaption();
  c.close("", "en");
  expect(c.lang).toBeUndefined();
  c.hear("два слова", "ru", "");
  c.hear("два слова тут", "ru", "");
  expect(c.lang).toBe("ru");
  c.replace("Два слова.", "uk", true);
  expect(c.lang).toBe("uk");
});

test("a language written without spaces gets none between sure words and the draft", () => {
  const c = new LiveCaption();
  c.hear("今日は雨", "ja", "");
  expect(c.hear("今日は雨が降ります", "ja", "").text).not.toContain(" ");
  expect(c.hear("今日は飴が降ります", "ja", "").text).not.toContain(" ");
});

test("a new phrase starts empty and without a language", () => {
  const c = new LiveCaption();
  c.close("one", "en");
  c.begin(0);
  expect(c.lang).toBeUndefined();
  expect(c.hear("дві три", "uk", "")).toEqual({ text: "дві", draft: 3 });
});

test("words are found in languages written without spaces, and no character is lost", () => {
  for (const text of ["今日は天気がいいです。", "Пам'ятайте, що «це» — не все…", "  a  b "]) expect(splitWords(text).join("")).toBe(text);
  expect(splitWords("今日は天気がいいです。").length).toBeGreaterThan(2);
});
