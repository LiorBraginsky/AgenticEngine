import { expect, test } from "bun:test";
import { pictureList } from "../index.js";

test("a picture list is one choice: it shows the value it is given and tells the one that was pressed", () => {
  const picked: string[] = [];
  const list = pictureList({
    label: "Who", name: "who", onChange: (v) => picked.push(v),
    items: [{ value: "a", label: "Ann", picture: document.createElement("i") }, { value: "b", label: "Bob", picture: document.createElement("i") }],
  });
  const radios = [...list.el.querySelectorAll("input")];
  list.show("a");
  expect([list.el.getAttribute("role"), list.el.getAttribute("aria-label"), radios.map((r) => r.checked), picked]).toEqual(["radiogroup", "Who", [true, false], []]);
  expect(radios.map((r) => r.closest("label")!.textContent)).toEqual(["Ann", "Bob"]);
  radios[1]!.checked = true;
  radios[1]!.dispatchEvent(new window.Event("change"));
  expect(picked).toEqual(["b"]);
});
