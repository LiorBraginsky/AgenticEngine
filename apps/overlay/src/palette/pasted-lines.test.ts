import { expect, test } from "bun:test";
import { putLinesBack } from "./pasted-lines.js";

test("the line breaks a one-line field dropped come back where they were", () => {
  expect(putLinesBack("Hi, always be short Bye", "Hi,\nalways be short\r\n\r\nBye")).toBe("Hi,\nalways be short\n\nBye");
  expect(putLinesBack("Hi,always be shortBye", "Hi,\nalways be short\nBye\n")).toBe("Hi,\nalways be short\nBye");
});

test("words typed before, after and inside the pasted text stay, and so do the breaks between untouched lines", () => {
  expect(putLinesBack("Look: Hi, always be very short Bye now", "Hi,\nalways be short\nBye")).toBe("Look: Hi,\nalways be very short\nBye now");
  expect(putLinesBack("Dear all, always be short Bye", "Hi,\nalways be short\nBye")).toBe("Dear all, always be short\nBye");
});

test("a text that is not the pasted one, and a paste of one line, change nothing", () => {
  expect(putLinesBack("What is the weather?", "Hi,\nalways be short")).toBe("What is the weather?");
  expect(putLinesBack("always be short", "always be short\n")).toBe("always be short");
});
