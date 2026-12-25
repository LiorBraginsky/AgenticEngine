import { test, expect } from "bun:test";
import { closesWindow, CLOSED_BY_REQUEST } from "./close-on-request.js";
import { statusForEndReason } from "./session-end-reason.js";

test("statusForEndReason returns an error status for reason='error'", () => {
  const result = statusForEndReason("error");
  expect(result).not.toBeUndefined();
  expect(result!.variant).toBe("error");
  expect(result!.message).toBe("Something went wrong. Try again.");
  expect(result!.ms).toBe(2000);
});

test("statusForEndReason returns a timeout status for reason='timeout'", () => {
  const result = statusForEndReason("timeout");
  expect(result).not.toBeUndefined();
  expect(result!.variant).toBe("timeout");
  expect(result!.message).toBe("No response — the model is taking too long. Try again.");
  expect(result!.ms).toBe(2500);
});

test("statusForEndReason returns undefined for reason='completed'", () => {
  expect(statusForEndReason("completed")).toBeUndefined();
});

test("statusForEndReason returns undefined for reason='cancelled'", () => {
  expect(statusForEndReason("cancelled")).toBeUndefined();
});

test("statusForEndReason returns undefined for unknown reasons (open enum — never throw)", () => {
  expect(statusForEndReason("future_reason_from_daemon")).toBeUndefined();
  expect(statusForEndReason("")).toBeUndefined();
  expect(statusForEndReason("some_new_variant_v2")).toBeUndefined();
});

test("closed_by_request closes the window for a typed turn, and shows no status card", () => {
  expect(closesWindow({ reason: CLOSED_BY_REQUEST, spoken: false, voiceActive: false })).toBe(true);
  expect(statusForEndReason(CLOSED_BY_REQUEST)).toBeUndefined();
});

test("a spoken turn, a live voice session or any other reason closes nothing", () => {
  expect(closesWindow({ reason: CLOSED_BY_REQUEST, spoken: true, voiceActive: false })).toBe(false);
  expect(closesWindow({ reason: CLOSED_BY_REQUEST, spoken: false, voiceActive: true })).toBe(false);
  for (const reason of ["completed", "cancelled", "error", "timeout", "something_new"]) {
    expect(closesWindow({ reason, spoken: false, voiceActive: false })).toBe(false);
  }
});

test("a message that is too long is named as such, and stays long enough to read", () => {
  const status = statusForEndReason("too_long")!;
  expect(status.message).toBe("This is too long for the model. Send a shorter message, or pick another model.");
  expect(status.ms).toBeGreaterThan(5000);
});
