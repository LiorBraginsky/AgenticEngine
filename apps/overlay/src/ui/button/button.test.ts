import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { button, iconButton } from "../index.js";

const CSS = readFileSync(join(import.meta.dir, "button.css"), "utf8");

test("a plain button can sit tight in its line", () => {
  expect(button("All models", { kind: "plain", tight: true }).className).toBe("ds-btn ds-btn-plain ds-btn-tight");
  expect(button("Get a key", { kind: "plain", tight: false }).className).toBe("ds-btn ds-btn-plain");
});

test("a button that connects something is green", () => {
  expect(button("Connect", { kind: "connect" }).className).toBe("ds-btn ds-btn-connect");
  expect(button("Connect", { kind: "connect", size: "small" }).className).toBe("ds-btn ds-btn-connect ds-btn-compact");
});

test("a link has a size and a tone, and says nothing about the usual ones", () => {
  expect(button("Add a model", { kind: "link" }).className).toBe("ds-btn ds-btn-link");
  expect(button("Add a model", { kind: "link", size: "regular", tone: "accent" }).className).toBe("ds-btn ds-btn-link");
  expect(button("Remove", { kind: "link", tone: "quiet" }).className).toBe("ds-btn ds-btn-link ds-btn-quiet");
  expect(button("Delete", { kind: "link", size: "small", tone: "danger" }).className).toBe("ds-btn ds-btn-link ds-btn-small ds-btn-bad");
});

test("a link can stand in a sentence", () => {
  expect(button("About this", { kind: "link", inText: true }).className).toBe("ds-btn ds-btn-link ds-btn-in-text");
  expect(button("About this", { kind: "link", inText: false }).className).toBe("ds-btn ds-btn-link");
});

test("a button takes a class of its feature, a name, names for screen readers and data", () => {
  const b = button("Remove", { className: "secondary", attrs: { name: "drop", "aria-label": "Remove <b>one</b>", "data-action": "remove" } });
  expect(b.className).toBe("ds-btn secondary");
  expect([b.type, b.name, b.getAttribute("aria-label"), b.dataset["action"]]).toEqual(["button", "drop", "Remove <b>one</b>", "remove"]);
  expect(b.children.length).toBe(0);
});

test("a button and an icon button have a small size", () => {
  expect(button("Edit", { size: "small" }).className).toBe("ds-btn ds-btn-compact");
  expect(button("Forget", { kind: "danger", size: "small" }).className).toBe("ds-btn ds-btn-danger ds-btn-compact");
  expect(button("Save", { kind: "primary", size: "regular" }).className).toBe("ds-btn ds-btn-primary");
  const x = iconButton("x", "Close", { size: "small" });
  expect([x.className, x.querySelector("svg")?.getAttribute("width")]).toEqual(["ds-btn ds-btn-icon ds-btn-compact", "12"]);
});

test("a disabled button does not answer a click", () => {
  let clicks = 0;
  const b = button("Save", { disabled: true, onClick: () => clicks++ });
  document.body.append(b);
  b.click();
  b.remove();
  expect([b.disabled, clicks]).toEqual([true, 0]);
});

test("an icon button shows only the icon and says its label; without one it is not built", () => {
  let clicks = 0;
  const b = iconButton("x", "Remove <i>Ukrainian</i>", { onClick: () => clicks++, attrs: { "data-remove-voice": "uk" } });
  b.click();
  expect([b.className, b.type, b.textContent, b.getAttribute("aria-label"), b.dataset["removeVoice"], clicks]).toEqual(["ds-btn ds-btn-icon", "button", "", "Remove <i>Ukrainian</i>", "uk", 1]);
  expect([b.children.length, b.querySelector("svg")?.getAttribute("aria-hidden")]).toEqual([1, "true"]);
  expect(() => iconButton("x", " ")).toThrow("needs a label");
});

test("attributes cannot take the label of an icon button away", () => {
  expect(iconButton("x", "Close", { attrs: { "aria-label": "" } }).getAttribute("aria-label")).toBe("Close");
});

test("the look comes from tokens: no colour is written in the css", () => {
  expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
});
