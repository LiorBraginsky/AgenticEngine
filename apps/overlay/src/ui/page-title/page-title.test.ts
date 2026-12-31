import { expect, test } from "bun:test";
import { icon, showPageTitle } from "../index.js";

test("a page title can carry a mark, and the next page's title drops it", () => {
  const title = document.createElement("h1");
  showPageTitle(title, "Studio", icon("plug", 34));
  expect([title.textContent, title.querySelectorAll("svg").length, title.classList.contains("ds-title-marked")]).toEqual(["Studio", 1, true]);
  showPageTitle(title, "<b>Models</b>");
  expect([title.textContent, title.children.length, title.classList.contains("ds-title-marked")]).toEqual(["<b>Models</b>", 0, false]);
});
