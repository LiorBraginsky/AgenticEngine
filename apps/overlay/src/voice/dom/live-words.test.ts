import { expect, test } from "bun:test";
import { createLiveWords } from "../live-words.js";

function mount() {
  const el = document.createElement("span");
  const words = createLiveWords(el);
  const having = (cls: string) => [...el.querySelectorAll(`.${cls}`)].map((n) => n.textContent!.trim());
  return { el, set: words.set, having };
}

test("a word that stays keeps its element; only new words fade in", () => {
  const t = mount();
  t.set("one two");
  const [one, two] = [...t.el.children];
  t.set("one two three");
  expect([...t.el.children].slice(0, 2)).toEqual([one!, two!]);
  expect(t.having("lw-new")).toEqual(["three"]);
  expect(t.el.textContent).toBe("one two three");
});

test("one corrected word in the middle does not redraw its neighbours", () => {
  const t = mount();
  t.set("open the dour please");
  const [open, , , please] = [...t.el.children];
  t.set("Open the door please.");
  expect(t.el.textContent).toBe("Open the door please.");
  expect(t.having("lw-new")).toEqual(["door"]);
  expect(t.el.children[0]).toBe(open!);
  expect(t.el.children[3]).toBe(please!);
});

test("the draft at the end is marked, and loses the mark in place once it is sure", () => {
  const t = mount();
  t.set("one two three", "two three".length);
  expect(t.having("lw-draft")).toEqual(["two", "three"]);
  const two = t.el.children[1];
  t.set("one two three", "three".length);
  expect(t.having("lw-draft")).toEqual(["three"]);
  expect(t.el.children[1]).toBe(two!);
  expect(t.having("lw-new")).toEqual([]);
});

test("words are set as text, never parsed as HTML", () => {
  const t = mount();
  t.set("<img src=x onerror=alert(1)>");
  expect(t.el.querySelector("img")).toBeNull();
  expect(t.el.textContent).toBe("<img src=x onerror=alert(1)>");
});
