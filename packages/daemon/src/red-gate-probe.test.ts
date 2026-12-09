// Deliberately failing test: proves main's branch protection blocks a red PR.
// This PR must never merge; it is closed after the check.
import { test, expect } from "bun:test";

test("red gate probe fails on purpose", () => {
  expect(1).toBe(2);
});
