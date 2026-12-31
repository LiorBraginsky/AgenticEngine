import { expect, test } from "bun:test";
import { toRgb } from "./paint.js";

test("the colours of Appearance become the same colours on the screen edge", () => {
  const near = (got: readonly number[], want: readonly number[]): void => got.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 2));
  near(toRgb({ l: 1, c: 0, h: 0 }), [1, 1, 1]);
  near(toRgb({ l: 0.627955, c: 0.257683, h: 29.2339 }), [1, 0, 0]);
  near(toRgb({ l: 0.452014, c: 0.313214, h: 264.052 }), [0, 0, 1]);
});
