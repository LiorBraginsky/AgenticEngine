import { test, expect } from "bun:test";
import { shouldShowExpiry, shouldShowConfidence, formatTs } from "./fact-view.js";

test("expiry rule: shown only when non-default (non-null)", () => {
  expect(shouldShowExpiry({ expiry: null })).toBe(false);
  expect(shouldShowExpiry({ expiry: 1730000000000 })).toBe(true);
});
test("confidence rule: shown only when non-default (!== 1)", () => {
  expect(shouldShowConfidence({ confidence: 1 })).toBe(false);
  expect(shouldShowConfidence({ confidence: 0.5 })).toBe(true);
});
test("formatTs: null → em-dash; number → non-empty", () => {
  expect(formatTs(null)).toBe("—");
  expect(formatTs(1730000000000).length).toBeGreaterThan(0);
});
