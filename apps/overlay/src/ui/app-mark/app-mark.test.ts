import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appMark } from "../index.js";

test("an app shows its logo in its own colour, and a screen reader skips it", () => {
  const mark = appMark({ name: "Notes", logo: { path: "M1 1h22v22H1z", color: "#5e6ad2" } });
  const svg = mark.querySelector("svg");
  expect([mark.getAttribute("aria-hidden"), svg?.querySelector("path")?.getAttribute("d"), svg?.style.getPropertyValue("--app-ink")]).toEqual(["true", "M1 1h22v22H1z", "#5e6ad2"]);
  expect([svg?.classList.contains("ds-app-line"), mark.textContent]).toEqual([false, ""]);
});

test("a logo made of lines is drawn with lines", () => {
  expect(appMark({ name: "Files", logo: { path: "M3 7h18", line: true } }).querySelector("svg")?.classList.contains("ds-app-line")).toBe(true);
});

test("an app with no logo shows a sign when it was given one, else its first letter", () => {
  expect(appMark({ name: "By address", icon: "link" }).querySelector("svg.ds-icon")).not.toBeNull();
  const own = appMark({ name: "<b>my server</b>", size: "page" });
  expect([own.textContent, own.classList.contains("ds-app-mark-page"), own.querySelectorAll("b").length]).toEqual(["B", true, 1]);
});

test("the look comes from tokens: no colour is written in the css", () => {
  for (const name of ["app-mark/app-mark", "app-tile/app-tile", "line-group/line-group", "say-list/say-list"]) {
    expect(readFileSync(join(import.meta.dir, "..", `${name}.css`), "utf8")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  }
});
