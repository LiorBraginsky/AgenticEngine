import { expect, test } from "bun:test";
import { disclosure } from "./disclosure.js";

test("a long text is folded behind one button that says whether it is open", () => {
  const seen: boolean[] = [];
  const fold = disclosure({ label: "What is sent", name: "sent", onToggle: (on) => seen.push(on) }, ["Your messages."]);
  document.body.append(fold);
  const head = fold.querySelector("button")!;
  const body = document.getElementById(head.getAttribute("aria-controls") ?? "")!;
  expect([head.name, head.textContent, body.textContent]).toEqual(["sent", "What is sent", "Your messages."]);
  expect([head.getAttribute("aria-expanded"), body.hidden]).toEqual(["false", true]);
  head.click();
  expect([head.getAttribute("aria-expanded"), body.hidden]).toEqual(["true", false]);
  head.click();
  expect([head.getAttribute("aria-expanded"), body.hidden]).toEqual(["false", true]);
  expect(seen).toEqual([true, false]);
  fold.remove();
});

test("it can start open, and two of them never share a body", () => {
  const [a, b] = [disclosure({ label: "A", isOpen: true }, ["one"]), disclosure({ label: "B" }, ["two"])];
  expect(a.querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
  expect(a.querySelector("button")!.getAttribute("aria-controls")).not.toBe(b.querySelector("button")!.getAttribute("aria-controls"));
});
