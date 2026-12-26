import { expect, test } from "bun:test";
import { withLineBreaks } from "./pasted-lines.js";

test("a break in the field is sent as one line break, also when one edge of it was erased", () => {
  expect(withLineBreaks("Hi,\u2028 \u2028be short\u2028 \u2028\u2028 \u2028Bye")).toBe("Hi,\nbe short\n\nBye");
  expect(withLineBreaks("Hi,\u2028 be short")).toBe("Hi,\nbe short");
  expect(withLineBreaks("Hi, \u2028be short")).toBe("Hi,\nbe short");
  expect(withLineBreaks("Hi,\u2028be short")).toBe("Hi,\nbe short");
});

test("typed text is sent as it is", () => {
  expect(withLineBreaks("a  b c")).toBe("a  b c");
});
