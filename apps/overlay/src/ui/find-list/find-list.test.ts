import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chip, findBar, pressRow, shortList } from "../index.js";

afterEach(() => { document.body.replaceChildren(); });

const rowsOf = (n: number): HTMLElement[] => Array.from({ length: n }, (_, i) => pressRow({ title: `Model ${i + 1}` }));
const seen = (list: HTMLElement): string[] => [...list.children].map((n) => n.textContent ?? "").filter((text) => text !== "");

test("the bar says what is typed without the spaces around it, and which source is pressed", () => {
  const typed: string[] = [];
  const places: string[] = [];
  const bar = findBar({
    label: "Search models", name: "find", onSearch: (t) => typed.push(t), filters: [chip("Free")],
    source: { label: "Where from", name: "source", options: [{ value: "all", label: "All" }, { value: "here", label: "Local" }], value: "all", onChange: (v) => places.push(v) },
  });
  document.body.append(bar.el);
  const field = bar.el.querySelector<HTMLInputElement>('input[type="search"]')!;
  field.value = "  gem ";
  field.dispatchEvent(new window.Event("input"));
  expect([typed, bar.text(), field.getAttribute("aria-label")]).toEqual([["gem"], "gem", "Search models"]);
  const [all, here] = bar.el.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  expect([all?.checked, here?.checked]).toEqual([true, false]);
  here?.click();
  expect(places).toEqual(["here"]);
  bar.show("all");
  expect([all?.checked, places]).toEqual([true, ["here"]]);
  bar.clear();
  expect([bar.text(), typed]).toEqual(["", ["gem"]]);
});

test("a long list shows seven rows and opens on a press; a short one has no button", () => {
  const list = shortList({ many: "models" });
  document.body.append(list.el);
  list.show(rowsOf(7));
  expect(seen(list.el)).toHaveLength(7);
  list.show(rowsOf(9));
  const more = list.el.querySelector<HTMLButtonElement>(":scope > button[aria-expanded]")!;
  expect(seen(list.el).slice(6)).toEqual(["Model 7", "Show all 9 models"]);
  const scrolled: string[] = [];
  more.scrollIntoView = () => { scrolled.push(more.textContent ?? ""); };
  more.focus();
  more.click();
  expect(scrolled).toEqual([]);
  expect([seen(list.el).slice(7), more.getAttribute("aria-expanded"), document.activeElement === more]).toEqual([["Model 8", "Model 9", "Show fewer"], "true", true]);
  list.show(rowsOf(10));
  expect(seen(list.el)).toHaveLength(11);
  more.click();
  expect(scrolled).toEqual(["Show all 10 models"]);
  more.click();
  list.fold();
  expect(seen(list.el).at(-1)).toBe("Show all 10 models");
});

test("a search shows everything it found, and says so when it found nothing", () => {
  const list = shortList({ many: "voices", none: "No voice fits." });
  document.body.append(list.el);
  list.show(rowsOf(12), true);
  const said = list.el.querySelector('[role="status"]');
  expect(said?.textContent).toBe("");
  expect(seen(list.el)).toHaveLength(12);
  list.show([], true);
  expect([seen(list.el), list.el.querySelector('[role="status"]') === said]).toEqual([["No voice fits."], true]);
  list.show(rowsOf(1));
  expect(seen(list.el)).toEqual(["Model 1"]);
});

test("a row that stays keeps its place in the page and the focus", () => {
  const list = shortList({ many: "models" });
  document.body.append(list.el);
  const [first, second, third] = rowsOf(3);
  list.show([first!, second!, third!]);
  second!.focus();
  list.show([second!, third!]);
  expect([seen(list.el), document.activeElement === second]).toEqual([["Model 2", "Model 3"], true]);
  third!.focus();
  list.show([third!, second!]);
  expect([seen(list.el), document.activeElement === third]).toEqual([["Model 3", "Model 2"], true]);
  list.show([first!, third!, second!]);
  second!.focus();
  list.show([second!, first!, third!]);
  expect(document.activeElement === second).toBe(true);
});

test("the look comes from tokens", () => {
  expect(readFileSync(join(import.meta.dir, "find-list.css"), "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});
