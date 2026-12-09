import { test, expect, spyOn } from "bun:test";
import { withHttpStatusLog } from "./http-status-log.js";

test("a non-2xx response logs vendor, status and retry-after only; a 2xx logs nothing", async () => {
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    const replies = [
      new Response("secret body", { status: 429, headers: { "retry-after": "42", "x-goog-api-key": "AIza-test-secret" } }),
      new Response("ok", { status: 200 }),
    ];
    const f = withHttpStatusLog("google", (async () => replies.shift()!) as unknown as typeof fetch);
    expect((await f("https://example.test/v1?key=AIza-test-secret")).status).toBe(429);
    expect((await f("https://example.test/v1")).status).toBe(200);
    expect(err).toHaveBeenCalledTimes(1);
    const line = String(err.mock.calls[0]?.[0]);
    expect(line).toBe("[model-http] google HTTP 429 retry-after=42s");
  } finally {
    err.mockRestore();
  }
});
