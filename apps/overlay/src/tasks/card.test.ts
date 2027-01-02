import { expect, test } from "bun:test";
import type { TaskAnswer, TaskModel } from "@agentic/contracts";
import { renderTaskCard, SETTLE_MS } from "./card.js";
import { card, FILE_ASK, NOW, task } from "./fixtures.test-util.js";

function shown(ask = FILE_ASK, title = "Compare three note apps") {
  let at = NOW;
  const answers: TaskAnswer[] = [];
  const c = card(ask);
  const view = renderTaskCard({ task: task(1, { title, card: c }), card: c, mode: "auto", now: () => at, onAnswer: (a) => answers.push(a) });
  const press = (answer: TaskAnswer) => view.foot.querySelector<HTMLButtonElement>(`[data-answer="${answer}"]`)?.click();
  return { view, answers, press, pass: (ms: number) => { at += ms; } };
}

test("presses in the first half second are ignored, then one press answers once", () => {
  const t = shown();
  t.press("once");
  t.pass(SETTLE_MS - 1);
  t.press("once");
  expect(t.answers).toEqual([]);
  t.pass(1);
  t.press("deny");
  t.press("once");
  expect(t.answers).toEqual(["deny"]);
});

test("a press that began in the first half second answers nothing, however late it is let go", () => {
  for (const begin of [() => new window.Event("pointerdown", { bubbles: true }), () => new window.KeyboardEvent("keydown", { key: " ", bubbles: true })]) {
    const t = shown();
    const button = t.view.foot.querySelector<HTMLButtonElement>('[data-answer="once"]')!;
    t.pass(SETTLE_MS - 1);
    button.dispatchEvent(begin());
    t.pass(SETTLE_MS * 3);
    button.click();
    expect(t.answers).toEqual([]);
    button.dispatchEvent(begin());
    button.click();
    expect(t.answers).toEqual(["once"]);
  }
});

test("the half second starts again once the window is on screen, and after an answer that did not arrive", () => {
  const t = shown();
  t.pass(SETTLE_MS);
  t.view.settle();
  t.press("once");
  expect(t.answers).toEqual([]);
  t.pass(SETTLE_MS);
  t.press("once");
  t.view.release();
  t.press("once");
  expect(t.answers).toEqual(["once"]);
  t.pass(SETTLE_MS);
  t.press("once");
  expect(t.answers).toEqual(["once", "once"]);
});

test("a task that asks to start says which AI would do it", () => {
  const c = card({ kind: "start", starts: "task", text: "Compare them.", folder: null });
  const text = (model?: TaskModel) => renderTaskCard({ task: task(1, { card: c, ...(model ? { model } : {}) }), card: c, mode: "auto", now: () => NOW, onAnswer: () => {} }).el.textContent;
  expect(text({ ref: "a:b", name: "Grok 4", service: "xAI", local: false })).toContain("With Grok 4 from xAI");
  expect(text({ ref: "a:c", name: "Gemma", service: null, local: true })).toContain("With Gemma on this Mac");
  expect(text()).not.toContain("With ");
});

test("the model's and the file's words are text, never markup, and hidden characters show", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const { view } = shown({ ...FILE_ASK, path: `/Users/dana/Documents/${evil.replace("/", "")}\u202Etxt.md`, content: { text: `${evil}\u0000`, truncated: true } }, evil);
  expect(view.el.querySelector("img")).toBeNull();
  expect(view.el.textContent).toContain(`For: ${evil}`);
  expect(view.el.textContent).toContain(`${evil}\uFFFDtxt.md`);
  expect(view.el.querySelector("pre")?.textContent).toBe(`${evil}\uFFFD`);
  expect(view.el.textContent).toContain("Only the beginning is shown.");
});
