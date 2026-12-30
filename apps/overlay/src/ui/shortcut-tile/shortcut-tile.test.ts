import { expect, test } from "bun:test";
import { shortcutTile } from "../index.js";

test("a tile names what its shortcut does, shows the keys and says a problem under itself", () => {
  const picture = document.createElement("i");
  const tile = shortcutTile({ picture, name: "Open", blurb: "Type there.", attrs: { "data-hotkey": "palette" } });
  tile.show(["⌘", "K"], "Open, now ⌘K");
  expect(picture.closest("[aria-hidden]")).not.toBeNull();
  expect([tile.key.type, tile.key.dataset["hotkey"], tile.key.textContent, tile.key.getAttribute("aria-label")]).toEqual(["button", "palette", "⌘K", "Open, now ⌘K"]);
  const said = tile.el.querySelector("[role=status]")!;
  expect(tile.el.textContent).toBe("OpenType there.⌘K");
  tile.say("<b>⌘K</b> is taken.");
  expect([said.textContent, tile.el.lastElementChild === said, tile.el.querySelector("b")]).toEqual(["<b>⌘K</b> is taken.", true, null]);
  tile.say("");
  expect(said.textContent).toBe("");
});
