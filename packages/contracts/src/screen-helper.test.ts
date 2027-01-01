import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ScreenAnswer, ScreenAsk, ScreenLeft, WORKING_AT, WorkPlace } from "./screen-helper.js";

const fixture = (name: string): unknown[] =>
  readFileSync(join(import.meta.dir, "../../mac-helpers/screen/fixtures", name), "utf8").trim().split("\n").map((l): unknown => JSON.parse(l));

test("the place that the control helper works at fits the contract", () => {
  const told = JSON.parse(readFileSync(join(import.meta.dir, "../../mac-helpers/control/fixtures/working-at.json"), "utf8")) as { method: string; params: unknown };
  expect(told.method).toBe(WORKING_AT);
  expect(WorkPlace.parse(told.params).rect).toEqual({ x: 10.5, y: 20, w: 300, h: 24 });
  expect(WorkPlace.parse({ rect: null }).rect).toBeNull();
});

test("the daemon and the screen helper speak the same lines: both sides are tested against these files", () => {
  for (const ask of fixture("asks.jsonl")) expect(ScreenAsk.parse(ask) as unknown).toEqual(ask);
  const answers = fixture("answers.jsonl");
  const [seen, done, failed] = answers.slice(0, 3).map((a) => ScreenAnswer.parse(a));
  expect(seen).toMatchObject({ id: 1, window: { app: "Notes" }, nodes: [{ n: 0, parent: null, value: "", marks: [] }, { n: 1, parent: 0, value: "1", marks: ["focused"] }] });
  expect(done).toEqual({ id: 2, ok: true, shown: 1 });
  expect(failed).toEqual({ id: 3, ok: false, error: "no_permission" });
  expect(ScreenLeft.parse(answers[3])).toEqual({ left: 1 });
});
