import { expect, test } from "bun:test";
import { classifyAnswer, normalizeAnswer } from "./short-answer.js";

test("matcher: short affirmatives in uk / ru / en / surzhyk, with punctuation, case and fillers", () => {
  for (const yes of [
    "так", "Так!", "  так.  ", "да", "Да, давай", "ага", "угу", "yes", "Yes.", "OK", "ok!", "окей", "ок", "давай",
    "дозволяю", "Підтверджую", "подтверждаю", "go ahead", "Go ahead!", "так, давай", "yes please", "ок, будь ласка",
    "так давай роби", "ok давай", "да, конечно", "sure", "do it", "звісно", "окі",
  ]) {
    expect([yes, classifyAnswer(yes)]).toEqual([yes, "yes"]);
  }
});

test("matcher: short negatives", () => {
  for (const no of ["ні", "Ні.", "нет", "no", "No!", "скасуй", "cancel", "не треба", "не надо", "nope", "ні, дякую", "стоп", "отмена", "don't"]) {
    expect([no, classifyAnswer(no)]).toEqual([no, "no"]);
  }
});

test("matcher: anything longer, mixed or conditional stays unclear (the approval stays pending)", () => {
  for (const other of [
    "", "   ", "!!!", "так, але спочатку покажи файл", "так але", "yes but first show me", "да нет", "так ні", "не роби",
    "що це?", "what is this", "please", "будь ласка", "так так так так так", "yes yes yes yes yes", "так, видали інший файл",
    "дозволяю видалити все", "ok google", "no wait yes",
  ]) {
    expect([other, classifyAnswer(other)]).toEqual([other, "unclear"]);
  }
});

test("normalizeAnswer: NFKC, lowercase, punctuation and symbols dropped, apostrophes unified", () => {
  expect(normalizeAnswer("  ТАК!!! 👍 ")).toBe("так");
  expect(normalizeAnswer("Don’t")).toBe("don't");
  expect(normalizeAnswer("ｙｅｓ")).toBe("yes");
});
