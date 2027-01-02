import { expect, test } from "bun:test";
import { appGrid, appMark, appTile, button } from "../index.js";

const mark = (): HTMLElement => appMark({ name: "Notes" });

test("the whole tile is one button that says the app and its state, and ends with an arrow", () => {
  let presses = 0;
  const tile = appTile({ mark: mark(), title: "Notes", sub: "Asks before changes", attrs: { "data-id": "n1" }, onClick: () => presses++ });
  const [open] = tile.querySelectorAll("button");
  open!.click();
  expect([tile.querySelectorAll("button").length, open!.type, open!.dataset["id"], presses]).toEqual([1, "button", "n1", 1]);
  expect([open!.querySelector(".ds-app-text")?.textContent, tile.lastElementChild?.classList.contains("ds-icon")]).toEqual(["NotesAsks before changes", true]);
});

test("a tile with an action of its own keeps it beside its button, never inside, and drops the arrow", () => {
  const pressed: string[] = [];
  const end = button("Sign in", { onClick: () => pressed.push("end") });
  const tile = appTile({ mark: mark(), title: "Notes", sub: "", end, onClick: () => pressed.push("open") });
  end.click();
  expect([pressed, tile.lastElementChild === end, tile.querySelector(".ds-app-open")?.contains(end), tile.querySelector(".ds-app-sub")]).toEqual([["end"], true, false, null]);
});

test("a name is text, never markup, and a grid holds the tiles in their order", () => {
  const tiles = ["<i>a</i>", "b"].map((title) => appTile({ mark: mark(), title, sub: "<i>s</i>", onClick: () => undefined }));
  const grid = appGrid(tiles);
  expect([[...grid.children], grid.querySelector("i")]).toEqual([tiles, null]);
});
