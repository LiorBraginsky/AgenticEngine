import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { InPlan, StepDone, WentToWindow } from "./plan-step.js";

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dir, "../../mac-helpers/control/fixtures", name), "utf8"));

test("what the program answers to a step of a plan fits the contract", () => {
  const told = fixture("step-of-a-plan.json");
  expect(StepDone.parse(told)._meta.engine.same_page).toBe(true);
  expect(StepDone.parse(fixture("went-out.json"))._meta.engine).toMatchObject({ same_page: false, went_out: true });
  expect(StepDone.safeParse({ ...(told as object), isError: true }).success).toBe(false);
  expect(StepDone.safeParse(fixture("look-final.json")).success).toBe(false);
  expect([true, "last", false, "first"].map((mark) => InPlan.safeParse(mark).success)).toEqual([true, true, false, false]);
});

test("a move to another window is read in the words of the Mac helper", () => {
  expect(WentToWindow.parse(fixture("moved.json"))._meta.engine.moved).toEqual({ from: { app: "TextEdit", window: 41 }, to: { app: "Notes", window: 52 } });
});
