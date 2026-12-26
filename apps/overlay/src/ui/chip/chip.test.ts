import { expect, test } from "bun:test";
import { chip } from "../index.js";

test("a chip is a button that stays pressed until the next press, and says so", () => {
  const said: boolean[] = [];
  const free = chip("Free", { title: "Costs nothing", className: "ml-chip", attrs: { "data-filter": "free" }, onChange: (on) => said.push(on) });
  expect([free.type, free.className, free.textContent, free.title, free.dataset["filter"], free.getAttribute("aria-pressed")]).toEqual(["button", "ds-chip ml-chip", "Free", "Costs nothing", "free", "false"]);
  free.click();
  expect(free.getAttribute("aria-pressed")).toBe("true");
  free.click();
  expect([said, free.getAttribute("aria-pressed")]).toEqual([[true, false], "false"]);
});

test("a chip can start pressed", () => {
  const said: boolean[] = [];
  const cheap = chip("Cheap", { pressed: true, onChange: (on) => said.push(on) });
  expect([cheap.className, cheap.getAttribute("aria-pressed")]).toEqual(["ds-chip", "true"]);
  cheap.click();
  expect(said).toEqual([false]);
});
