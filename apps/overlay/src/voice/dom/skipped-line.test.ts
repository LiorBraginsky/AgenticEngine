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
  expect(read()).toEqual(["Voice is off."]);
  t.v.setState("listening");
  expect(read()).toEqual(["Listening…"]);
  t.v.caption(skip("t2", "Since morning."));
  t.v.caption({ type: "user", text: "Since morning." });
  expect(read()).toEqual(["Since morning."]);
});

function orb() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const answered: string[] = [];
  const bubbles: boolean[] = [];
  const v = createCompanionView(host, ORB, { onOrbClick: () => {}, onAnswer: (turnId) => answered.push(turnId), onBubble: (on) => bubbles.push(on), presenceDeps: { mountAvatar: () => null } });
  v.setState("listening");
  const bubble = host.querySelector<HTMLElement>(".cp-bubble")!;
  const lines = () => (bubble.hidden ? [] : [...bubble.querySelectorAll(".cp-words, .ds-dim > span")].map((n) => n.textContent).filter((text) => text !== ""));
  return { v, answered, bubbles, bubble, lines, buttons: () => [...bubble.querySelectorAll("button")] };
}

test("with the orb a skipped phrase takes the place of the words being heard, with a button that answers that turn", () => {
  const t = orb();
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "Do not go" });
  t.v.caption(skip("t1", "Do not go there alone."));
  t.v.setState("listening");
  expect(t.lines()).toEqual(["Do not go there alone."]);
  expect(t.buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["Answer: Do not go there alone."]);
  t.v.caption(skip("t2", "They had been waiting."));
  expect(t.lines()).toEqual(["They had been waiting."]);
  expect(t.bubbles).toEqual([true]);
  t.buttons()[0]!.click();
  expect(t.answered).toEqual(["t2"]);
  t.v.caption({ type: "user", text: "They had been waiting." });
  expect(t.lines()).toEqual(["They had been waiting."]);
  expect(t.buttons()).toEqual([]);
  t.v.setState("thinking");
  expect(t.lines()).toEqual(["They had been waiting."]);
  expect(t.bubbles).toEqual([true]);
  t.v.setState("listening");
  expect(t.lines()).toEqual([]);
});

test("with the orb the bubble goes when the time of the phrase is over, and keeps what Engine is saying", () => {
  const t = orb();
  t.v.caption(skip("t1", "Alone?"));
  t.v.caption({ type: "skip_over" });
  expect(t.bubbles).toEqual([true, false]);
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "Two things." });
  t.v.caption(skip("t2", "Alone?"));
  expect(t.lines()).toEqual(["Two things.", "Alone?"]);
  t.v.caption({ type: "skip_over" });
  expect(t.lines()).toEqual(["Two things."]);
  expect(t.buttons()).toEqual([]);
});

test("with the orb a screen reader is not told about a skipped phrase", () => {
  const t = orb();
  const live = () => t.bubble.getAttribute("aria-live");
  t.v.caption(skip("t1", "Alone?"));
  expect(live()).toBe("off");
  t.v.caption({ type: "user", text: "Plans?" });
  expect(live()).toBe("polite");
});

test("no skipped phrase beside a tucked orb, a muted one, an offer, or with the text of the bubble turned off", () => {
  const t = orb();
  t.v.setWords(false);
  t.v.caption(skip("t1", "Alone?"));
  expect(t.lines()).toEqual([]);
  t.v.setWords(true);
  expect(t.lines()).toEqual(["Alone?"]);
  t.v.setTucked("left");
  expect(t.lines()).toEqual([]);
  t.v.setTucked(null);
  const button = document.createElement("button");
  t.v.setOffer({ text: "Voice is off.", button });
  expect(t.lines()).toEqual(["Voice is off."]);
  expect(t.buttons()[0]).toBe(button);
  t.v.setOffer(null);
  t.v.setState("listening");
  t.v.caption(skip("t2", "Alone?"));
  t.v.setState("muted");
  expect(t.lines()).toEqual(["Muted"]);
  expect(t.buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["Unmute microphone"]);
});
