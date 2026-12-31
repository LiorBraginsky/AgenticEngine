import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { longText, type LongText } from "../index.js";

const fieldOf = (t: LongText): HTMLTextAreaElement => t.el.querySelector("textarea")!;
const countOf = (t: LongText): HTMLElement => t.el.querySelector<HTMLElement>("p")!;
function type(t: LongText, text: string): void {
  fieldOf(t).value = text;
  fieldOf(t).dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
}

test("the count appears near the limit, and over it says how much is too many", () => {
  let inputs = 0;
  const t = longText({ label: "Notes", limit: 2_000, placeholder: "For example", onInput: () => inputs++ });
  type(t, "a".repeat(1_799));
  expect([countOf(t).hidden, t.over()]).toEqual([true, 0]);
  type(t, "a".repeat(1_800));
  expect([countOf(t).hidden, countOf(t).textContent]).toEqual([false, "1,800 of 2,000 characters"]);
  type(t, "a".repeat(2_012));
  expect([countOf(t).textContent, t.over(), fieldOf(t).getAttribute("aria-invalid")]).toEqual(["2,012 of 2,000 characters, 12 too many", 12, "true"]);
  expect([inputs, t.value().length, fieldOf(t).getAttribute("aria-label"), fieldOf(t).placeholder]).toEqual([3, 2_012, "Notes", "For example"]);
  expect(fieldOf(t).getAttribute("aria-describedby")).toBe(countOf(t).id);
});

test("Command and Enter submits, Enter alone and Escape do not", () => {
  let sent = 0;
  const t = longText({ label: "Notes", limit: 100, onSubmit: () => sent++ });
  const press = (key: string, metaKey = false): boolean => fieldOf(t).dispatchEvent(new window.KeyboardEvent("keydown", { key, metaKey, cancelable: true, bubbles: true }) as unknown as Event);
  expect([press("Enter"), press("Escape"), sent]).toEqual([true, true, 0]);
  expect([press("Enter", true), sent]).toEqual([false, 1]);
});

test("a new text from outside leaves the caret where it was", () => {
  const t = longText({ label: "Notes", limit: 100 });
  document.body.append(t.el);
  t.show("one\ntwo");
  t.focus();
  fieldOf(t).setSelectionRange(3, 3);
  t.show("one\ntwo\nthree");
  expect([t.value(), fieldOf(t).selectionStart, fieldOf(t).selectionEnd]).toEqual(["one\ntwo\nthree", 3, 3]);
});

test("the look comes from tokens: no colour is written in the css", () => {
  expect(readFileSync(join(import.meta.dir, "long-text.css"), "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});
