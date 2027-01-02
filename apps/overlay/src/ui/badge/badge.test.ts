import { expect, test } from "bun:test";
import { badge } from "../index.js";

test("a badge is one short text, quiet unless it is told to stand out", () => {
  const quiet = badge("In use");
  expect([quiet.tagName, quiet.className, quiet.textContent]).toEqual(["SPAN", "ds-badge", "In use"]);
  expect(badge("Recommended", { tone: "accent", className: "own-badge" }).className).toBe("ds-badge ds-badge-accent own-badge");
  expect([quiet.querySelector("svg"), badge("In use", { lead: "check" }).firstElementChild?.tagName.toLowerCase()]).toEqual([null, "svg"]);
  expect(badge("<b>x</b>").querySelector("b")).toBeNull();
});
