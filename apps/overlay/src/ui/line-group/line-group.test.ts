import { expect, test } from "bun:test";
import { boxLine, lineGroup, segments } from "../index.js";

test("a group of lines has a heading, a word under it, one control for all and one in each line", () => {
  const all = segments("All", [{ value: "a", label: "A" }], () => undefined).el;
  const one = segments("One", [{ value: "a", label: "A" }], () => undefined).el;
  const line = boxLine("<b>Open a page</b>", one, { "data-tool": "open" });
  const group = lineGroup({ title: "Can read", sub: "Changes nothing", control: all }, [line]);
  expect([group.querySelector("h2")?.textContent, group.querySelector("p")?.textContent, group.querySelector(".ds-line-head")?.contains(all)]).toEqual(["Can read", "Changes nothing", true]);
  expect([line.dataset["tool"], line.contains(one), line.querySelector("b"), group.querySelector(".ds-line-box")?.children.length]).toEqual(["open", true, null, 1]);
});

test("a group with only a heading shows nothing in place of the rest", () => {
  const group = lineGroup({ title: "Can read" }, []);
  expect([group.querySelector("p"), group.querySelector(".ds-line-head")?.children.length]).toEqual([null, 1]);
});
