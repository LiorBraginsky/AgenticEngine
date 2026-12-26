import { expect, test } from "bun:test";
import { asShown, withLineBreaks } from "./pasted-lines.js";

test("a break in the field is sent as one line break, also when one edge of it was erased", () => {
  expect(withLineBreaks("Hi,\u2028 \u2028be short\u2028 \u2028\u2028 \u2028Bye")).toBe("Hi,\nbe short\n\nBye");
  expect(withLineBreaks("Hi,\u2028 be short")).toBe("Hi,\nbe short");
  expect(withLineBreaks("Hi, \u2028be short")).toBe("Hi,\nbe short");
  expect(withLineBreaks("Hi,\u2028be short")).toBe("Hi,\nbe short");
});

test("typed text is sent as it is", () => {
  expect(withLineBreaks("a  b c")).toBe("a  b c");
});

test("every kind of line end is kept in the field, a leading one too", () => {
  for (const end of ["\n", "\r\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"]) {
    expect(asShown(`${end}Hi,${end}Bye`)).not.toMatch(/[\n\r\v\f\u0085\u2029]/u);
    expect(withLineBreaks(asShown(`${end}Hi,${end}Bye`))).toBe("\nHi,\nBye");
  }
});
