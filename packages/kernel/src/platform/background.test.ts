import { expect, spyOn, test } from "bun:test";
import { background } from "./background.js";

test("a rejection is logged with the name of the work and goes no further", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (err: unknown): void => void unhandled.push(err);
  process.on("unhandledRejection", onUnhandled);
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    background(Promise.reject(new Error("disk full")), "rituals");
    background(Promise.reject("text"), "voice");
    background(Promise.resolve(1), "quiet");
    background(undefined, "nothing");
    await new Promise((r) => setImmediate(r));
    expect(log.mock.calls).toEqual([
      ["[rituals] background work failed (non-fatal):", "disk full"],
      ["[voice] background work failed (non-fatal):", "non-Error thrown"],
    ]);
    expect(unhandled).toEqual([]);
  } finally {
    log.mockRestore();
    process.off("unhandledRejection", onUnhandled);
  }
});
