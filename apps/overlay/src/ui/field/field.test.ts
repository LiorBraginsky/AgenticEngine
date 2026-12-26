import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { radio, textArea, textField } from "../index.js";

const CSS = readFileSync(join(import.meta.dir, "field.css"), "utf8");
const say = (target: EventTarget, type: string): boolean => target.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);

test("a field takes a name, a type, a state and further attributes", () => {
  const f = textField({ value: "https://a.example", name: "address", type: "url", disabled: true, attrs: { spellcheck: "false", list: "known" } });
  expect([f.className, f.name, f.getAttribute("type"), f.value, f.disabled]).toEqual(["ds-field", "address", "url", "https://a.example", true]);
  expect([f.getAttribute("spellcheck"), f.getAttribute("list")]).toEqual(["false", "known"]);
});

test("a time field keeps its value", () => {
  const f = textField({ value: "22:30", type: "time" });
  expect([f.type, f.value]).toEqual(["time", "22:30"]);
});

test("a field without options is an open text field without a name", () => {
  const f = textField({ value: "" });
  expect([f.type, f.disabled, f.hasAttribute("name"), f.hasAttribute("aria-label")]).toEqual(["text", false, false, false]);
});

test("a field for longer text keeps its lines and its height", () => {
  const a = textArea({ value: "one\ntwo", rows: 4, label: "Fact" });
  expect([a.className, a.value, a.getAttribute("rows"), a.getAttribute("aria-label")]).toEqual(["ds-field ds-area", "one\ntwo", "4", "Fact"]);
  expect(textArea({ value: "" }).getAttribute("rows")).toBe("3");
});

test("a radio belongs to its group and tells when it is picked", () => {
  let picked = 0;
  const r = radio({ name: "mode", value: "auto", onPick: () => picked++, attrs: { "aria-labelledby": "auto-name" } });
  expect([r.className, r.type, r.name, r.value, r.checked, r.getAttribute("aria-labelledby")]).toEqual(["ds-radio", "radio", "mode", "auto", false, "auto-name"]);
  r.checked = true;
  say(r, "change");
  expect(picked).toBe(1);
});

test("the look comes from tokens: no colour is written in the css", () => {
  expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});
