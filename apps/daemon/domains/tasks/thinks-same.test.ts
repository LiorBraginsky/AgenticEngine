import { expect, test } from "bun:test";
import type { ThinkingChoice } from "../models/index.js";
import { createThinksSame } from "./thinks-same.js";

test("a model is asked again after a minute, keeps its last answer until then, and one that breaks is not called the same", async () => {
  let now = 0;
  let choice: ThinkingChoice = "levels";
  let asked = 0;
  const thinksSame = createThinksSame((ref) => ({ thinkingChoice: () => (asked++, ref === "broken" ? Promise.reject(new Error("gone")) : Promise.resolve(choice)) }), () => now);
  const poll = async (ref: string): Promise<boolean> => {
    const said = thinksSame(ref);
    await new Promise((r) => setImmediate(r));
    return said;
  };
  expect([await poll("m"), await poll("m"), asked]).toEqual([false, false, 1]);
  choice = "always_same";
  now = 59_999;
  expect([await poll("m"), asked]).toEqual([false, 1]);
  now = 60_000;
  await poll("m");
  expect([await poll("m"), asked]).toEqual([true, 2]);
  expect([await poll("broken"), await poll("broken")]).toEqual([false, false]);
});
