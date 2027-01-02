export interface StallWatchOptions {
  firstByteMs?: number;
  idleMs?: number;
}

export const DEFAULT_FIRST_BYTE_MS = 20_000;
export const DEFAULT_IDLE_MS = 60_000;

export const LOCAL_STALL: Required<StallWatchOptions> = { firstByteMs: 180_000, idleMs: 180_000 };

function span(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms`;
}

export class ModelStallError extends Error {
  override readonly name = "ModelStallError";
}

export function findStallError(err: unknown): ModelStallError | undefined {
  for (let e: unknown = err, depth = 0; e !== null && typeof e === "object" && depth < 5; depth++) {
    if (e instanceof ModelStallError) return e;
    const o = e as { cause?: unknown; lastError?: unknown };
    e = o.lastError ?? o.cause;
  }
  return undefined;
}

function watchBody(
  body: ReadableStream<Uint8Array>,
  idleMs: number,
  abort: (reason: ModelStallError) => void,
  done: () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const stalled = new Promise<"stalled">((resolve) => {
        timer = setTimeout(() => resolve("stalled"), idleMs);
      });
      try {
        const next = await Promise.race([reader.read(), stalled]);
        if (next === "stalled") {
          const err = new ModelStallError(`provider stopped responding for ${span(idleMs)}`);
          abort(err);
          void reader.cancel(err).catch(() => {});
          controller.error(err);
          done();
          return;
        }
        if (next.done) {
          controller.close();
          done();
        } else controller.enqueue(next.value);
      } catch (err: unknown) {
        controller.error(err);
        done();
      } finally {
        clearTimeout(timer);
      }
    },
    cancel(reason) {
      clearTimeout(timer);
      done();
      return reader.cancel(reason);
    },
  });
}

export function withStallWatch(fetchImpl?: typeof globalThis.fetch, opts: StallWatchOptions = {}, patience = 1): typeof globalThis.fetch {
  const firstByteMs = (opts.firstByteMs ?? DEFAULT_FIRST_BYTE_MS) * patience;
  const idleMs = (opts.idleMs ?? DEFAULT_IDLE_MS) * patience;
  const wrapped = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const ctrl = new AbortController();
    const outer = init?.signal;
    const onOuterAbort = (): void => ctrl.abort(outer?.reason);
    if (outer?.aborted) ctrl.abort(outer.reason);
    else outer?.addEventListener("abort", onOuterAbort, { once: true });

    const firstByte = setTimeout(() => {
      ctrl.abort(new ModelStallError(`provider sent no response in ${span(firstByteMs)}`));
    }, firstByteMs);
    let res: Response;
    try {
      res = await (fetchImpl ?? globalThis.fetch)(input, { ...init, signal: ctrl.signal });
    } catch (err: unknown) {
      outer?.removeEventListener("abort", onOuterAbort);
      throw ctrl.signal.reason instanceof ModelStallError ? ctrl.signal.reason : err;
    } finally {
      clearTimeout(firstByte);
    }
    if (!res.body) {
      outer?.removeEventListener("abort", onOuterAbort);
      return res;
    }
    const body = watchBody(
      res.body,
      idleMs,
      (reason) => ctrl.abort(reason),
      () => outer?.removeEventListener("abort", onOuterAbort),
    );
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  return wrapped as typeof globalThis.fetch;
}
