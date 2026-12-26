import { expect, test } from "bun:test";
import { keepPastedLines, withLineBreaks } from "./pasted-lines.js";

function pasteInto(text: string): { taken: boolean; inserted: string[] } {
  const input = document.createElement("input");
  const inserted: string[] = [];
  const real = document.execCommand;
  document.execCommand = (_name, _ui, value) => inserted.push(value ?? "") > 0;
  keepPastedLines(input);
  const e = Object.assign(new window.Event("paste", { cancelable: true }), { clipboardData: { getData: () => text } });
  input.dispatchEvent(e);
  document.execCommand = real;
  return { taken: e.defaultPrevented, inserted };
}

test("a paste of several lines keeps its breaks in the field, and they are sent as line breaks", () => {
  const { taken, inserted } = pasteInto("Hi,\nalways be short\r\n\r\nBye\n");
  expect(taken).toBe(true);
  expect(inserted.map(withLineBreaks)).toEqual(["Hi,\nalways be short\n\nBye"]);
  expect(inserted[0]).not.toMatch(/[\n\r]/);
});

test("a paste of one line is left to the browser", () => {
  expect(pasteInto("always be short\n")).toEqual({ taken: false, inserted: [] });
});
