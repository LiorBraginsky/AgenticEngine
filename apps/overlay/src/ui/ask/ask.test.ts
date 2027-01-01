import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ask } from "../index.js";

const press = (name: string): void => document.querySelector<HTMLButtonElement>(`dialog [name="${name}"]`)!.click();
const boxes = (): number => document.querySelectorAll("dialog").length;

let from: HTMLButtonElement;
let yeses = 0;
function open(): HTMLDialogElement {
  yeses = 0;
  from = document.createElement("button");
  document.body.append(from);
  from.focus();
  return ask({ title: "Delete <b>North</b>?", text: "Engine will not hear you.", yes: "Delete", onYes: () => yeses++ });
}
afterEach(() => {
  document.querySelector("dialog")?.remove();
  from.remove();
});

test("the question is a modal with its words tied to it, and the keyboard starts on Cancel", () => {
  const box = open();
  expect([box.open, document.activeElement?.textContent, [...box.querySelectorAll("button")].map((b) => b.textContent)]).toEqual([true, "Cancel", ["Cancel", "Delete"]]);
  const said = ["aria-labelledby", "aria-describedby"].map((a) => document.getElementById(box.getAttribute(a)!)?.textContent);
  expect([said, box.querySelector("b")]).toEqual([["Delete <b>North</b>?", "Engine will not hear you."], null]);
});

test("Cancel and Escape change nothing and give the keyboard back; only the red button says yes", () => {
  open();
  press("ask-cancel");
  expect([boxes(), yeses, document.activeElement === from]).toEqual([0, 0, true]);
  from.remove();
  open().close();
  expect([boxes(), yeses, document.activeElement === from]).toEqual([0, 0, true]);
  from.remove();
  open();
  press("ask-yes");
  expect([boxes(), yeses]).toEqual([0, 1]);
});

test("a longer question keeps each of its lines apart, and all of them are tied to it", () => {
  const box = ask({ title: "Delete?", text: ["First.", "Second."], yes: "Delete", onYes: () => undefined });
  from = document.createElement("button");
  const words = document.getElementById(box.getAttribute("aria-describedby")!);
  expect([...words!.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["First.", "Second."]);
});

test("the look comes from tokens: no colour is written in the css", () => {
  expect(readFileSync(join(import.meta.dir, "ask.css"), "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});
