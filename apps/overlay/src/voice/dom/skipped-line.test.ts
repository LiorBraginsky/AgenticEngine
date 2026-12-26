import { expect, test } from "bun:test";
import type { CaptionEvent } from "../captions.js";
import { createCompanionView } from "../companion-view.js";
import { createPillView } from "../pill-view.js";

const ORB = { mode: "orb", character: "ember" } as const;
const skip = (turnId: string, text: string): CaptionEvent => ({ type: "skipped", turnId, text });

function pill() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const answered: string[] = [];
  const v = createPillView(host, ORB, () => {}, (turnId) => answered.push(turnId));
  v.setState("listening");
  const shown = (css: string) => [...host.querySelectorAll<HTMLElement>(css)].filter((n) => n.closest("[hidden]") === null);
  const answer = () => shown("button").find((b) => b.textContent === "Answer");
  return { v, answered, shown, answer, log: host.querySelector<HTMLElement>('[role="log"]')!, lines: () => shown(".vp-line, .vp-status, .ds-dim > span").map((n) => n.textContent) };
}

test("a skipped phrase takes the place of the words being heard, with a button that answers that turn", () => {
  const t = pill();
  expect(t.answer()).toBeUndefined();
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "Do not go" });
  t.v.caption(skip("t1", "Do not go there alone."));
  t.v.setState("listening");
  expect(t.lines()).toEqual(["Do not go there alone."]);
  expect(t.answer()!.getAttribute("aria-label")).toBe("Answer: Do not go there alone.");
  t.v.caption(skip("t2", "They had been waiting."));
  expect(t.lines()).toEqual(["They had been waiting."]);
  t.answer()!.click();
  expect(t.answered).toEqual(["t2"]);
  t.v.caption({ type: "user", text: "They had been waiting." });
  expect(t.lines()).toEqual(["They had been waiting."]);
  expect(t.shown(".vp-line")).toHaveLength(1);
  expect(t.answer()).toBeUndefined();
});

test("when its time is over the pill shows its state again, or the talk as it was", () => {
  const t = pill();
  t.v.caption(skip("t1", "Alone?"));
  t.v.caption({ type: "skip_over" });
  expect(t.lines()).toEqual(["Listening…"]);
  t.v.caption({ type: "user", text: "Plans?" });
  t.v.caption({ type: "engine", text: "Two things." });
  const before = t.shown(".vp-line").map((n) => n.outerHTML);
  t.v.caption(skip("t2", "Alone?"));
  expect(t.lines()).toEqual(["Plans?", "Two things.", "Alone?"]);
  t.v.caption({ type: "skip_over" });
  expect(t.shown(".vp-line").map((n) => n.outerHTML)).toEqual(before);
});

test("a screen reader hears nothing about a skipped phrase, and hears the talk and the errors as before", () => {
  const t = pill();
  const read = () => [...t.log.children].filter((n) => !n.hasAttribute("hidden") && n.getAttribute("aria-hidden") !== "true").map((n) => n.textContent);
  expect(read()).toEqual(["Listening…"]);
  t.v.caption({ type: "partial", text: "Alone" });
  t.v.caption(skip("t1", "Alone?"));
  expect(read()).toEqual([]);
  t.v.caption({ type: "skip_over" });
  expect(t.lines()).toEqual(["Listening…"]);
  expect(read()).toEqual([]);
  t.v.setState("error", "voice_disabled");
  expect(read()).toEqual(["Voice is off: turn it on in Settings"]);
  t.v.setState("listening");
  expect(read()).toEqual(["Listening…"]);
  t.v.caption(skip("t2", "Since morning."));
  t.v.caption({ type: "user", text: "Since morning." });
  expect(read()).toEqual(["Since morning."]);
});

test("with the orb a skipped phrase leaves no words in the bubble", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const v = createCompanionView(host, ORB, { onOrbClick: () => {}, presenceDeps: { mountAvatar: () => null } });
  const bubble = host.querySelector<HTMLElement>(".cp-bubble")!;
  v.setState("hearing");
  v.caption({ type: "partial", text: "Do not go" });
  expect(bubble.textContent).toBe("Do not go");
  v.caption(skip("t1", "Do not go there alone."));
  expect([v.bubble, bubble.textContent]).toEqual([false, ""]);
  v.setState("listening");
  v.caption({ type: "skip_over" });
  expect([v.bubble, bubble.textContent]).toEqual([false, ""]);
});
