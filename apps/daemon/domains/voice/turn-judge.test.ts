import { expect, test } from "bun:test";
import { judgeTurn } from "./turn-judge.js";

test.each([
  ["own", false, undefined, "answer"],
  ["own", true, undefined, "answer"],
  ["own", false, "others", "answer"],
  ["unsure", false, undefined, "answer"],
  ["unsure", true, "others", "answer"],
  ["other", false, undefined, "ask"],
  ["other", false, "engine", "answer"],
  ["other", false, "unsure", "answer"],
  ["other", false, "others", "skip"],
  ["other", true, undefined, "skip"],
  ["other", true, "engine", "skip"],
] as const)("voice %s, a question waiting %p, verdict %s: %s", (whose, questionWaiting, verdict, judgement) => {
  expect(judgeTurn({ whose, questionWaiting, ...(verdict === undefined ? {} : { verdict }) })).toBe(judgement);
});
