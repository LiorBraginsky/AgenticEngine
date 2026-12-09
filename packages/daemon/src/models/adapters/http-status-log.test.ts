import { test, expect, spyOn } from "bun:test";
import { withHttpStatusLog } from "./http-status-log.js";

function clock(...times: number[]): () => number {
  return () => times.shift() ?? 0;
}

test("a non-2xx response logs vendor, status, retry-after and time only; a fast 2xx logs nothing", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const replies = [
      new Response("secret body", { status: 429, headers: { "retry-after": "42", "x-goog-api-key": "AIza-test-secret" } }),
      new Response("ok", { status: 200 }),
    ];
    const f = withHttpStatusLog("google", (async () => replies.shift()!) as unknown as typeof fetch, clock(0, 120, 200, 300));
    expect((await f("https://example.test/v1?key=AIza-test-secret")).status).toBe(429);
    expect((await f("https://example.test/v1")).status).toBe(200);
    expect(err.mock.calls.map((c) => String(c[0]))).toEqual(["[model-http] google HTTP 429 retry-after=42s after 120ms"]);
  } finally {
    err.mockRestore();
  }
});

test("a slow 2xx and a network failure are logged with their time", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    let n = 0;
    const impl = (async () => {
      if (n++ === 0) return new Response("ok", { status: 200 });
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const f = withHttpStatusLog("google", impl, clock(0, 7000, 10, 40));
    await f("https://example.test/v1");
    await expect(f("https://example.test/v1")).rejects.toThrow("fetch failed");
    expect(err.mock.calls.map((c) => String(c[0]))).toEqual([
      "[model-http] google HTTP 200 slow: headers after 7000ms",
      "[model-http] google no response (TypeError) after 30ms",
    ]);
  } finally {
    err.mockRestore();
  }
});
