import { expect, test } from "bun:test";
import { sayList } from "../index.js";

test("phrases a person can say stand in quotes, one under another, as text", () => {
  const list = sayList(["Open <b>it</b>", "Find my notes"]);
  expect([[...list.children].map((li) => li.textContent), list.querySelector("b")]).toEqual([["“Open <b>it</b>”", "“Find my notes”"], null]);
});
