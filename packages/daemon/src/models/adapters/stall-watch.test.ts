import { test, expect } from "bun:test";
import { ModelStallError, findStallError, withStallWatch } from "./stall-watch.js";

/**
 * A fake server: waits `headersAfterMs`, then streams `chunks` with `gapMs` between them.
 * Every wait is cancelled by the request's abort or the body's cancel, so no timer outlives a test.
 */
function server(headersAfterMs: number, chunks: string[], gapMs: number): typeof fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    const wait = (ms: number): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
      });
    await wait(headersAfterMs);
    const enc = new TextEncoder();
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (i >= chunks.length) return c.close();
        if (i > 0) await wait(gapMs).catch(() => undefined);
        if (signal?.aborted) return;
        c.enqueue(enc.encode(chunks[i++]!));
      },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
}

test("no response headers within firstByteMs → ModelStallError, not a generic abort", async () => {
  const f = withStallWatch(server(5_000, ["x"], 0), { firstByteMs: 40, idleMs: 5_000 });
  const err = await f("https://x.test").then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ModelStallError);
  expect((err as Error).message).toBe("provider sent no response in 40ms");
});

test("a long answer that keeps streaming is never cut, even past idleMs in total", async () => {
  const f = withStallWatch(server(0, ["a", "b", "c", "d", "e", "f", "g", "h"], 100), { firstByteMs: 5_000, idleMs: 400 });
  expect(await (await f("https://x.test")).text()).toBe("abcdefgh"); // ~700 ms total > 400 ms idle, gaps 4x below it
});

test("silence mid-stream longer than idleMs → the body read fails with ModelStallError", async () => {
  const f = withStallWatch(server(0, ["a", "b"], 5_000), { firstByteMs: 5_000, idleMs: 50 });
  const res = await f("https://x.test");
  const err = await res.text().then(() => null, (e: unknown) => e);
  expect(findStallError(err)).toBeInstanceOf(ModelStallError);
});

test("the caller's own abort still cancels the call", async () => {
  const ctrl = new AbortController();
  const f = withStallWatch(server(5_000, ["x"], 0), { firstByteMs: 10_000, idleMs: 10_000 });
  const p = f("https://x.test", { signal: ctrl.signal });
  ctrl.abort(new Error("caller gave up"));
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).not.toBeInstanceOf(ModelStallError);
});

test("findStallError looks through cause / lastError wrappers", () => {
  const stall = new ModelStallError("s");
  expect(findStallError({ lastError: { cause: stall } })).toBe(stall);
  expect(findStallError(new Error("other"))).toBeUndefined();
});
