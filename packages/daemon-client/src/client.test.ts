/** The daemon client's transport rules, each pinned against a recording fake fetch and fake timers. */
import { describe, expect, test } from "bun:test";
import { DAEMON_HTTP_BASE, ROUTE_IO } from "@agentic/contracts";
import { createDaemonClient, parseReply, type DaemonClientDeps, type Timers } from "./index.js";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

const TOKEN = ["tok", "test", "0123456789"].join("-");
const BASE = "http://127.0.0.1:4321";

function recorder(reply: (call: Call) => Promise<Response> = () => Promise.resolve(new Response("{}", { status: 200 }))) {
  const calls: Call[] = [];
  const fetchFn = (url: string, init?: RequestInit): Promise<Response> => {
    const call = { url, init };
    calls.push(call);
    return reply(call);
  };
  return { calls, fetchFn };
}

/** Timers that never fire on their own: `fire()` runs the pending ones, `cleared` says what was cleared. */
function fakeTimers() {
  let next = 0;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const set: number[] = [];
  const cleared: number[] = [];
  const timers: Timers = {
    set: (fn, ms) => {
      next += 1;
      pending.set(next, { fn, ms });
      set.push(ms);
      return next;
    },
    clear: (h) => {
      cleared.push(h as number);
      pending.delete(h as number);
    },
  };
  return {
    timers,
    set,
    cleared,
    pending: () => pending.size,
    fire: (): void => {
      for (const [h, t] of [...pending]) {
        pending.delete(h);
        t.fn();
      }
    },
  };
}

function client(over: Partial<DaemonClientDeps> & Pick<DaemonClientDeps, "fetchFn">) {
  return createDaemonClient({ token: TOKEN, baseUrl: BASE, timers: fakeTimers().timers, ...over });
}

/** A fetch that answers only when the request is aborted: it then rejects, like the real one. */
function hangingFetch(): (url: string, init?: RequestInit) => Promise<Response> {
  return (_url, init) =>
    new Promise((_resolve, reject) => {
      if (init?.signal?.aborted === true) reject(new DOMException("aborted", "AbortError"));
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
}

/** A 200 whose body never ends until the request's signal aborts (then the read rejects, like the real fetch). */
function hangingBody(signal: AbortSignal | null | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
    },
  });
  return new Response(body, { status: 200 });
}

const headersOf = (c: Call | undefined): Record<string, string> => (c?.init?.headers ?? {}) as Record<string, string>;

describe("rule 1: URL and method come from the route table", () => {
  test("a route without parameters, on the default base", async () => {
    const r = recorder();
    await createDaemonClient({ fetchFn: r.fetchFn, token: TOKEN }).send("settings.view");
    expect(r.calls[0]?.url).toBe(`${DAEMON_HTTP_BASE}/settings`);
    expect(r.calls[0]?.init?.method).toBe("GET");
  });

  test("path parameters are encoded by pathOf", async () => {
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn });
    await c.send("memory.thread", { params: { id: "a/b c" } });
    await c.send("connectors.update", { params: { id: "x" }, body: { enabled: false } });
    expect(r.calls.map((x) => [x.init?.method, x.url])).toEqual([
      ["GET", `${BASE}/memory/thread/a%2Fb%20c`],
      ["PATCH", `${BASE}/connectors/x`],
    ]);
  });

  test("a query route gets its query string in key order, undefined values left out", async () => {
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn });
    await c.send("proactive.list", { query: { after: "3", epoch: "e-1" } });
    await c.send("proactive.list", { query: { after: "0" } });
    await c.send("settings.local-models", { query: { endpoint: "ollama" } });
    expect(r.calls.map((x) => x.url)).toEqual([
      `${BASE}/proactive?after=3&epoch=e-1`,
      `${BASE}/proactive?after=0`,
      `${BASE}/settings/local-models?endpoint=ollama`,
    ]);
    expect(r.calls.every((x) => x.init?.body === undefined)).toBe(true);
  });
});

describe("rule 2: the token rides the Authorization header only", () => {
  test("every request carries it; the function form is read at call time", async () => {
    const r = recorder();
    let n = 0;
    const c = client({ fetchFn: r.fetchFn, token: () => `${TOKEN}-${++n}` });
    await c.send("settings.view");
    await c.send("memory.forget", { body: { target_type: "fact", fact_id: "f", reason: "r" } });
    expect(r.calls.map((x) => headersOf(x)["Authorization"])).toEqual([`Bearer ${TOKEN}-1`, `Bearer ${TOKEN}-2`]);
    for (const x of r.calls) {
      expect(x.url).not.toContain(TOKEN);
      expect(String(x.init?.body ?? "")).not.toContain(TOKEN);
    }
  });

  test("the header name can be the lower-case form (the rituals client's)", async () => {
    const r = recorder();
    await client({ fetchFn: r.fetchFn, authHeader: "authorization" }).send("rituals.view");
    expect(headersOf(r.calls[0])).toEqual({ authorization: `Bearer ${TOKEN}` });
  });

  test("the token is in no returned value and no thrown error", async () => {
    const r = recorder(() => Promise.reject(new Error("down")));
    const c = client({ fetchFn: r.fetchFn });
    const outcomes = [
      await c.send("settings.view"),
      await c.send("memory.thread", { params: { id: ".." } }),
    ];
    expect(JSON.stringify(outcomes)).not.toContain(TOKEN);
    const thrown = await c.send("settings.view", undefined, { headers: { Authorization: "x" } as never }).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect(String((thrown as Error).message)).not.toContain(TOKEN);
  });
});

describe("rule 3: body encoding", () => {
  test("a JSON body is JSON.stringify(body) with content-type: application/json", async () => {
    const r = recorder();
    await client({ fetchFn: r.fetchFn }).send("settings.key", { body: { provider: "openai", value: "v" } });
    expect(r.calls[0]?.init?.method).toBe("POST");
    expect(r.calls[0]?.init?.body).toBe(JSON.stringify({ provider: "openai", value: "v" }));
    expect(headersOf(r.calls[0])).toEqual({ Authorization: `Bearer ${TOKEN}`, "content-type": "application/json" });
  });

  test("an empty object is sent as {}; a body-less POST has no body and no content-type", async () => {
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn });
    await c.send("rituals.run-skip", { params: { id: "r1" }, body: {} });
    await c.send("connectors.check", { params: { id: "c1" } });
    expect(r.calls[0]?.init?.body).toBe("{}");
    expect(r.calls[1]?.init && "body" in r.calls[1].init).toBe(false);
    expect(headersOf(r.calls[1])).toEqual({ Authorization: `Bearer ${TOKEN}` });
  });

  test("the caller's content-type name wins, and may be sent on a body-less GET", async () => {
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn });
    await c.send("memory.edit", { body: { target_type: "fact", fact_id: "f", replacement: "x", reason: "r" } }, { headers: { "Content-Type": "application/json" } });
    await c.send("rituals.view", undefined, { headers: { "content-type": "application/json" } });
    expect(headersOf(r.calls[0])).toEqual({ Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" });
    expect(headersOf(r.calls[1])).toEqual({ Authorization: `Bearer ${TOKEN}`, "content-type": "application/json" });
  });
});

describe("rule 4: only declared extra headers", () => {
  test("a route's own header passes; content-type and accept pass everywhere", async () => {
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn });
    await c.send("settings.save", { body: {} as never }, { headers: { "if-match": '"rev"' } });
    await c.send("settings.view", undefined, { headers: { accept: "application/json" } });
    expect(headersOf(r.calls[0])["if-match"]).toBe('"rev"');
    expect(headersOf(r.calls[1])["accept"]).toBe("application/json");
  });

  test("any other name throws and nothing is sent", async () => {
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn });
    for (const name of ["Authorization", "authorization", "Origin", "x-other"]) {
      await expect(c.send("settings.view", undefined, { headers: { [name]: "x" } as never })).rejects.toThrow(`header "${name}"`);
    }
    // A route's own header is not allowed on another route.
    await expect(c.send("settings.view", undefined, { headers: { "if-match": "x" } as never })).rejects.toThrow('header "if-match"');
    // The same name twice in two casings.
    await expect(c.send("settings.view", undefined, { headers: { accept: "a", Accept: "b" } })).rejects.toThrow("given twice");
    expect(r.calls).toHaveLength(0);
  });
});

describe("rule 5: timeout", () => {
  test("the route's timeout by default, the caller's when given, none for null", async () => {
    const t = fakeTimers();
    const r = recorder();
    const c = client({ fetchFn: r.fetchFn, timers: t.timers });
    await c.send("settings.view");
    await c.send("connectors.apps-call", { body: { connector_id: "c", tool_name: "t", arguments: {} } });
    await c.send("memory.threads", undefined, { timeoutMs: 2500 });
    await c.send("rituals.view");
    await c.send("settings.view", undefined, { timeoutMs: null });
    expect(t.set as (number | null)[]).toEqual([ROUTE_IO["settings.view"].timeoutMs, ROUTE_IO["connectors.apps-call"].timeoutMs, 2500]);
    // No timer, no caller signal: no signal at all (the rituals client sends none today).
    expect(r.calls[3]?.init && "signal" in r.calls[3].init).toBe(false);
    expect(r.calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(t.pending()).toBe(0);
  });

  test("the timer aborts a fetch that hangs: network, and the timer is cleared", async () => {
    const t = fakeTimers();
    const c = client({ fetchFn: hangingFetch(), timers: t.timers });
    const p = c.send("settings.view");
    t.fire();
    expect(await p).toEqual({ kind: "network" });
    expect(t.pending()).toBe(0);
  });

  test("without read, the timer is cleared when the headers arrive", async () => {
    const t = fakeTimers();
    const r = recorder((call) => Promise.resolve(hangingBody(call.init?.signal)));
    const sent = await client({ fetchFn: r.fetchFn, timers: t.timers }).send("settings.view");
    expect(sent.kind).toBe("response");
    expect(t.cleared).toEqual([1]);
    expect(t.pending()).toBe(0);
    expect(r.calls[0]?.init?.signal?.aborted).toBe(false);
  });

  test("with read, the timer covers the read: a hanging body aborts to unreadable", async () => {
    const t = fakeTimers();
    const r = recorder((call) => Promise.resolve(hangingBody(call.init?.signal)));
    const p = client({ fetchFn: r.fetchFn, timers: t.timers }).send("connectors.list", undefined, { read: (res) => res.json() });
    // Wait for the read to start (the fetch has been called), then let the timer fire.
    while (r.calls.length === 0) await Promise.resolve();
    expect(t.pending()).toBe(1);
    t.fire();
    const sent = await p;
    expect(sent).toMatchObject({ kind: "unreadable", status: 200, ok: true });
    expect(t.pending()).toBe(0);
  });

  test("with read, its value is returned and the timer is cleared after it", async () => {
    const t = fakeTimers();
    const r = recorder(() => Promise.resolve(Response.json({ connectors: [] }, { status: 200 })));
    let pendingDuringRead = -1;
    const sent = await client({ fetchFn: r.fetchFn, timers: t.timers }).send("connectors.list", undefined, {
      read: async (res) => {
        pendingDuringRead = t.pending();
        return (await res.json()) as unknown;
      },
    });
    expect(sent).toMatchObject({ kind: "response", status: 200, ok: true, value: { connectors: [] } });
    expect(pendingDuringRead).toBe(1);
    expect(t.pending()).toBe(0);
  });

  test("a body that is not JSON: read rejects, unreadable keeps the status", async () => {
    const r = recorder(() => Promise.resolve(new Response("not json", { status: 502 })));
    const sent = await client({ fetchFn: r.fetchFn }).send("connectors.list", undefined, { read: (res) => res.json() });
    expect(sent).toMatchObject({ kind: "unreadable", status: 502, ok: false });
  });

  test("a fetch rejection is network, and the timer is cleared", async () => {
    const t = fakeTimers();
    const r = recorder(() => Promise.reject(new TypeError("connection refused")));
    expect(await client({ fetchFn: r.fetchFn, timers: t.timers }).send("settings.view")).toEqual({ kind: "network" });
    expect(t.pending()).toBe(0);
  });

  test("the caller's signal aborts the request; with no timer it goes to fetch as is", async () => {
    const ctrl = new AbortController();
    const c = client({ fetchFn: hangingFetch() });
    const p = c.send("settings.view", undefined, { signal: ctrl.signal });
    ctrl.abort();
    expect(await p).toEqual({ kind: "network" });

    const r = recorder();
    const own = new AbortController();
    await client({ fetchFn: r.fetchFn }).send("rituals.view", undefined, { signal: own.signal });
    expect(r.calls[0]?.init?.signal).toBe(own.signal);

    const gone = new AbortController();
    gone.abort();
    expect(await client({ fetchFn: hangingFetch() }).send("settings.view", undefined, { signal: gone.signal })).toEqual({ kind: "network" });
  });

  test("the caller's signal also ends a read that hangs: unreadable, and the timer is cleared", async () => {
    const t = fakeTimers();
    const own = new AbortController();
    const r = recorder((call) => Promise.resolve(hangingBody(call.init?.signal)));
    const reading = Promise.withResolvers<undefined>();
    const p = client({ fetchFn: r.fetchFn, timers: t.timers }).send("connectors.list", undefined, {
      signal: own.signal,
      read: (res) => {
        reading.resolve(undefined);
        return res.json();
      },
    });
    await reading.promise;
    own.abort();
    expect(r.calls[0]?.init?.signal?.aborted).toBe(true);
    expect(await p).toMatchObject({ kind: "unreadable", status: 200, ok: true });
    expect(t.pending()).toBe(0);
  });
});

describe("rule 6: a refused parameter sends nothing", () => {
  test.each([[".."], ["."], [""]])("memory.thread id %p is refused", async (id) => {
    const r = recorder();
    const sent = await client({ fetchFn: r.fetchFn }).send("memory.thread", { params: { id } });
    expect(sent.kind).toBe("refused");
    expect(r.calls).toHaveLength(0);
  });

  test("a lone surrogate is refused", async () => {
    const r = recorder();
    const sent = await client({ fetchFn: r.fetchFn }).send("connectors.remove", { params: { id: "\uD800" } });
    expect(sent).toMatchObject({ kind: "refused" });
    expect(r.calls).toHaveLength(0);
  });

  test("a route no client calls is refused at run time too", async () => {
    const r = recorder();
    const sent = await client({ fetchFn: r.fetchFn }).send("proactive.offer" as never, { body: {} } as never);
    expect(sent).toMatchObject({ kind: "refused" });
    expect(r.calls).toHaveLength(0);
  });
});

describe("rule 7: parseReply uses the table's schema", () => {
  test("a success status with a matching body, a mismatch, a non-success status, a 204", () => {
    expect(parseReply("connectors.list", 200, { connectors: [] })).toEqual({ ok: true, data: { connectors: [] } });
    expect(parseReply("connectors.list", 200, { nope: 1 }).ok).toBe(false);
    expect(parseReply("connectors.list", 401, { error: "unauthorized" }).ok).toBe(false);
    expect(parseReply("memory.forget", 204, undefined)).toEqual({ ok: true, data: undefined });
  });
});
