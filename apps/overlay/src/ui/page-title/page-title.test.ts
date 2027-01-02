import { expect, test } from "bun:test";
import { icon, showPageTitle } from "../index.js";

test("a page title can carry a mark, and the next page's title drops it", () => {
  const title = document.createElement("h1");
  showPageTitle(title, "Studio", icon("plug", 34));
  expect([title.textContent, title.querySelectorAll("svg").length, title.classList.contains("ds-title-marked")]).toEqual(["Studio", 1, true]);
  showPageTitle(title, "<b>Models</b>");
  expect([title.textContent, title.children.length, title.classList.contains("ds-title-marked")]).toEqual(["<b>Models</b>", 0, false]);
});

test("words under the name are not part of the page's name, and the next page drops them", () => {
  const title = document.createElement("h1");
  title.id = "t";
  showPageTitle(title, "Notes", icon("plug", 34), "Pages and lists");
  const name = title.querySelector(`#${title.getAttribute("aria-labelledby")}`);
  expect([name?.textContent, title.querySelector(`#${title.getAttribute("aria-describedby")}`)?.textContent]).toEqual(["Notes", "Pages and lists"]);
  showPageTitle(title, "Models");
  expect([title.textContent, title.hasAttribute("aria-labelledby"), title.hasAttribute("aria-describedby")]).toEqual(["Models", false, false]);
});
