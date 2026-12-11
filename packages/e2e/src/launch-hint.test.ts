import { expect, test } from "bun:test";
import { errors } from "playwright-core";
import { launchHint } from "./harness.js";

// Regression (2026-12-11): a hung Chrome on a locked Mac was reported as "Install Google Chrome".
test("a launch timeout says the browser hung, not that it is missing", () => {
  expect(launchHint(new errors.TimeoutError("Timeout 60000ms exceeded."))).toContain("E2E_HEADED=1");
  expect(launchHint(new Error("Executable doesn't exist at /x"))).toContain("Install Google Chrome");
});
