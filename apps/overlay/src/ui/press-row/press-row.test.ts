import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pressRow, pressWith } from "../index.js";

const CSS = readFileSync(join(import.meta.dir, "press-row.css"), "utf8");
const partsOf = (row: Element): string[] => [...row.children].map((c) => c.className);

test("a row is one button: a title, and only the parts it was given", () => {
  const plain = pressRow({ title: "Facts" });
  expect([plain.type, plain.className, plain.textContent]).toEqual(["button", "ds-press", "Facts"]);
  expect(partsOf(plain)).toEqual(["ds-press-text"]);
  const mark = document.createElement("i");
  const full = pressRow({ title: "House model", sub: "Local", mark: true, lead: mark, aside: "Free" });
  expect(partsOf(full)).toEqual(["ds-press-mark", "ds-press-lead", "ds-press-text", "ds-press-aside"]);
  expect([full.querySelector(".ds-press-sub")?.textContent, full.querySelector(".ds-press-lead > i") === mark]).toEqual(["Local", true]);
  expect(partsOf(pressRow({ title: "x", sub: "", lead: null, aside: "" }))).toEqual(["ds-press-text"]);
});

test("a row takes a look, a class of its feature and attributes, and answers a press", () => {
  let presses = 0;
  const row = pressRow({ title: "Trip", look: "tile", className: "tk-row", attrs: { role: "option", "data-task": "1" }, onClick: () => presses++ });
  row.click();
  expect([row.className, row.getAttribute("role"), row.dataset["task"], presses]).toEqual(["ds-press ds-press-tile tk-row", "option", "1", 1]);
  expect(pressRow({ title: "Model", look: "bare" }).className).toBe("ds-press ds-press-bare");
});

test("a row that opens a page ends with an arrow and keeps its line even when it is first", () => {
  const row = pressRow({ title: "Studio", sub: "Thinks", look: "door" });
  expect([row.className, row.lastElementChild?.tagName.toLowerCase(), row.textContent]).toEqual(["ds-press ds-press-door", "svg", "StudioThinks"]);
  expect(pressRow({ title: "Studio" }).querySelector("svg")).toBeNull();
  expect(CSS).toContain(":first-child:not(.ds-press-bare, .ds-press-tile, .ds-press-door)");
});

test("the mark is filled for a chosen row and for one of several rows in use at once", () => {
  for (const chosen of ['[aria-checked="true"]', '[aria-pressed="true"]']) expect(CSS).toMatch(new RegExp(`\\.ds-press:is\\([^)]*${chosen.replace(/[\\[\]]/g, "\\$&")}[^)]*\\) > \\.ds-press-mark \\{`));
});

test("a title is text, never markup", () => {
  const row = pressRow({ title: "<b>x</b>", sub: "<i>y</i>" });
  expect([row.querySelector("b, i"), row.textContent]).toEqual([null, "<b>x</b><i>y</i>"]);
});

test("a row with controls of its own keeps them beside its button, never inside", () => {
  const [row, del] = [pressRow({ title: "Model", look: "bare" }), document.createElement("button")];
  const line = pressWith(row, [null, del], "v-pick");
  expect([line.className, [...line.children].map((c) => c === row || c === del), row.contains(del)]).toEqual(["ds-press-with v-pick", [true, true], false]);
});

test("the look comes from tokens: no colour is written in the css", () => {
  expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});

test("a row that wraps puts what stands at its end on a line of its own in a narrow window", () => {
  expect(pressRow({ title: "Studio", mark: true, wraps: true }).className).toBe("ds-press ds-press-wraps");
  expect(CSS).toMatch(/@media \(max-width: 820px\) \{\s*:root button\.ds-press-wraps \{ flex-wrap: wrap;/);
});
