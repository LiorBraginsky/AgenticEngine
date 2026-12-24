import { expect, test } from "bun:test";
import { createPoseAsker, parseOrbPose } from "./orb-pose.js";

test("a pose from another window is taken only when every value is a finite number", () => {
  expect(parseOrbPose({ at: 5, values: [1, 2] })).toEqual({ at: 5, values: [1, 2] });
  for (const bad of [null, "x", {}, { at: 5 }, { at: NaN, values: [1] }, { at: 5, values: [1, null] }, { at: 5, values: ["1"] }, { at: 5, values: new Array(1_000).fill(0) }]) {
    expect(parseOrbPose(bad)).toBeUndefined();
  }
});

test("each question gets its own answer, and one nobody answers does not hang", async () => {
  const ids: number[] = [];
  const asker = createPoseAsker((id) => { ids.push(id); }, 5);
  const [first, second, lost] = [asker.ask(), asker.ask(), asker.ask()];
  asker.answered({ id: ids[1], pose: { at: 2, values: [2] } });
  asker.answered({ id: ids[0], pose: { at: 1, values: [1] } });
  asker.answered("noise");
  expect(await first).toEqual({ at: 1, values: [1] });
  expect(await second).toEqual({ at: 2, values: [2] });
  expect(await lost).toBeUndefined();
});
