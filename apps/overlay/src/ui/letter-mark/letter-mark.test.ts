import { expect, test } from "bun:test";
import { letterMark } from "../index.js";

test("a name without a logo shows its first letter, in the size it is asked for, and a screen reader skips it", () => {
  const mark = letterMark("studio", 34);
  expect([mark.textContent, mark.getAttribute("width"), mark.getAttribute("height"), mark.getAttribute("aria-hidden")]).toEqual(["S", "34", "34", "true"]);
  expect([letterMark("(9 Lives)").textContent, letterMark("Їжак").textContent, letterMark(" - ").textContent]).toEqual(["9", "Ї", ""]);
  expect(letterMark("<b>x</b>").querySelector("b")).toBeNull();
});
