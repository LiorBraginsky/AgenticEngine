import { test, expect, jest } from "bun:test";
import { HideScheduler } from "./hide-scheduler.js";

test("HideScheduler: one scheduled hide fires once", () => {
  jest.useFakeTimers();
  try {
    const fired: string[] = [];
    const s = new HideScheduler();

    s.scheduleHide(1200, () => fired.push("cancel-handler-hide"));

    jest.advanceTimersByTime(1200);
    expect(fired).toEqual(["cancel-handler-hide"]);

    jest.advanceTimersByTime(5000);
    expect(fired).toEqual(["cancel-handler-hide"]);
  } finally {
    jest.useRealTimers();
  }
});

test("HideScheduler: a second schedule replaces the first", () => {
  jest.useFakeTimers();
  try {
    const fired: string[] = [];
    const s = new HideScheduler();

    s.scheduleHide(1200, () => fired.push("cancel-handler-hide"));

    s.scheduleHide(1200, () => fired.push("then-else-hide"));

    jest.advanceTimersByTime(1200);
    expect(fired).toEqual(["then-else-hide"]);
  } finally {
    jest.useRealTimers();
  }
});

test("HideScheduler: nothing scheduled, nothing fires", () => {
  jest.useFakeTimers();
  try {
    const fired: string[] = [];
    const s = new HideScheduler();
    jest.advanceTimersByTime(10_000);
    expect(fired).toEqual([]);

    s.scheduleHide(100, () => fired.push("probe"));
    jest.advanceTimersByTime(100);
    expect(fired).toEqual(["probe"]);
  } finally {
    jest.useRealTimers();
  }
});

test("HideScheduler: a hide fires at its delay, not before", () => {
  jest.useFakeTimers();
  try {
    const fired: string[] = [];
    const s = new HideScheduler();

    s.scheduleHide(1200, () => fired.push("picker-teardown"));

    jest.advanceTimersByTime(1199);
    expect(fired).toEqual([]);

    jest.advanceTimersByTime(1);
    expect(fired).toEqual(["picker-teardown"]);
  } finally {
    jest.useRealTimers();
  }
});
