import { test, expect } from "bun:test";
import { buildForgetControl, buildEditControl } from "./actions.js";

function host(child: HTMLElement): HTMLElement {
  const d = document.createElement("div");
  d.appendChild(child);
  document.body.appendChild(d);
  return d;
}

test("forget: first click ARMS (does not confirm), second click confirms exactly once", () => {
  let confirmed = 0;
  const btn = buildForgetControl(() => { confirmed += 1; });
  host(btn);
  btn.click();
  expect(confirmed).toBe(0);
  expect(btn.textContent).toContain("Release the reference");
  btn.click();
  expect(confirmed).toBe(1);
  expect(btn.disabled).toBe(true);
});

test("edit: opens a textarea seeded with current text; Save emits the edited text", () => {
  let saved = "";
  const btn = buildEditControl("old", (t) => { saved = t; });
  const parent = host(btn);
  btn.click();
  const ta = parent.querySelector("textarea")!;
  expect(ta.value).toBe("old");
  ta.value = "corrected";
  parent.querySelector<HTMLButtonElement>(".act-save")!.click();
  expect(saved).toBe("corrected");
});

test("edit: Cancel closes the editor and re-enables the Edit button", () => {
  const btn = buildEditControl("old", () => {});
  const parent = host(btn);
  btn.click();
  expect(btn.disabled).toBe(true);
  const cancel = Array.from(parent.querySelectorAll("button")).find((b) => b.textContent === "Cancel")!;
  cancel.click();
  expect(parent.querySelector(".inline-editor")).toBeNull();
  expect(btn.disabled).toBe(false);
});

test("edit: does not open a second editor on repeated Edit clicks", () => {
  const btn = buildEditControl("old", () => {});
  const parent = host(btn);
  btn.click();
  btn.click();
  expect(parent.querySelectorAll(".inline-editor").length).toBe(1);
});

test("edit: Save waits for text", () => {
  const saved: string[] = [];
  const btn = buildEditControl("old", (t) => { saved.push(t); });
  const parent = host(btn);
  btn.click();
  const ta = parent.querySelector("textarea")!;
  const save = parent.querySelector<HTMLButtonElement>(".act-save")!;
  for (const blank of ["", "  \n "]) {
    ta.value = blank;
    ta.dispatchEvent(new window.Event("input") as unknown as Event);
    expect(save.disabled).toBe(true);
    save.click();
  }
  expect(saved).toEqual([]);
  ta.value = "new";
  ta.dispatchEvent(new window.Event("input") as unknown as Event);
  save.click();
  expect(saved).toEqual(["new"]);
});

test("edit: typing while a fact is being saved does not save it twice", () => {
  const saved: string[] = [];
  const btn = buildEditControl("old", (t) => { saved.push(t); });
  const parent = host(btn);
  btn.click();
  const ta = parent.querySelector("textarea")!;
  const save = parent.querySelector<HTMLButtonElement>(".act-save")!;
  ta.value = "first";
  save.click();
  ta.value = "first and more";
  ta.dispatchEvent(new window.Event("input") as unknown as Event);
  save.click();
  expect(saved).toEqual(["first"]);
});
