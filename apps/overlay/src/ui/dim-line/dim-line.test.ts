import { expect, test } from "bun:test";
import { dimLine } from "./dim-line.js";

test("one line of text with a button whose name says what it acts on", () => {
  let presses = 0;
  const line = dimLine("Answer", () => presses++);
  line.set("Do not go there alone.");
  const act = line.el.querySelector("button")!;
  expect(line.el.textContent).toBe("Do not go there alone.Answer");
  expect(act.getAttribute("aria-label")).toBe("Answer: Do not go there alone.");
  act.click();
  expect(presses).toBe(1);
});

test("new words keep the same button, so the keyboard stays on it", () => {
  const line = dimLine("Answer", () => undefined);
  document.body.append(line.el);
  line.set("One.");
  const act = line.el.querySelector("button")!;
  act.focus();
  line.set("<b>Two.</b>");
  expect(document.activeElement).toBe(act);
  expect(act.getAttribute("aria-label")).toBe("Answer: <b>Two.</b>");
  expect(line.el.querySelector("b")).toBeNull();
  line.el.remove();
});
