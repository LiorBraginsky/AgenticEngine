import { expect, test } from "bun:test";
import { checkRow } from "../index.js";

test("a row that is checked says so, changes with a press and keeps still when it may not change", () => {
  const changes: boolean[] = [];
  const row = checkRow({ title: "Notes", sub: "A server", checked: true, attrs: { "data-name": "notes" }, onChange: (on) => void changes.push(on) });
  const seen = [row.getAttribute("role"), row.dataset["name"], row.getAttribute("aria-checked")];
  row.click();
  seen.push(row.getAttribute("aria-checked"));
  row.click();
  expect([seen, row.getAttribute("aria-checked"), changes]).toEqual([["checkbox", "notes", "true", "false"], "true", [false, true]]);
  const still = checkRow({ title: "Old", checked: false, disabled: true, onChange: (on) => void changes.push(on) });
  still.click();
  expect([still.getAttribute("aria-checked"), still.getAttribute("aria-disabled"), changes.length]).toEqual(["false", "true", 2]);
});
