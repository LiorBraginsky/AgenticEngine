import { test, expect, describe, beforeEach, afterAll } from "bun:test";
import { _resetDetectedToolSupport, detectedToolSupport, roleTarget, type EndpointConfig } from "./config.js";
import { askToolSupport, BrainToolDetector } from "./tool-support.js";
import type { FetchFn } from "@agentic/kernel";

const OLLAMA: EndpointConfig = { name: "ollama", baseUrl: "http://127.0.0.1:11434/v1", loopback: true, profile: "ollama" };
const ENV = {
  LLM_PROVIDER: "llm",
  AGENTIC_MODEL_BRAIN: "openai-compat:gemma4:e4b@ollama",
  AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
};

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeShow(reply: () => Response | Promise<Response>): { fetchFn: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return reply();
    },
  };
}

const caps = (capabilities: unknown): Response => Response.json({ capabilities, license: "x", details: {} });

beforeEach(() => _resetDetectedToolSupport());
afterAll(() => _resetDetectedToolSupport());

describe("askToolSupport", () => {
  test("asks Ollama's own API at the origin, with the model id, and follows no redirect", async () => {
    const f = fakeShow(() => caps(["completion", "tools"]));
    expect(await askToolSupport(OLLAMA, "gemma4:e4b", f.fetchFn)).toBe("yes");
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("http://127.0.0.1:11434/api/show");
    expect(f.calls[0]!.init?.method).toBe("POST");
    expect(f.calls[0]!.init?.redirect).toBe("error");
    expect(JSON.parse(String(f.calls[0]!.init?.body))).toEqual({ model: "gemma4:e4b" });
    expect(new Headers(f.calls[0]!.init?.headers).has("authorization")).toBe(false);
  });

  test("a model without the tools capability: no", async () => {
    expect(await askToolSupport(OLLAMA, "m", fakeShow(() => caps(["completion", "vision"])).fetchFn)).toBe("no");
  });

  test("unknown: no capabilities field, wrong shape, not JSON, 404, refused connection", async () => {
    const replies: Array<() => Response | Promise<Response>> = [
      () => Response.json({ license: "x" }),
      () => caps("tools"),
      () => new Response("<html>", { status: 200 }),
      () => Response.json({ error: "model 'm' not found" }, { status: 404 }),
      () => Promise.reject(new TypeError("connection refused")),
    ];
    for (const r of replies) expect(await askToolSupport(OLLAMA, "m", fakeShow(r).fetchFn)).toBe("unknown");
  });

  test("unknown: a reply over the size cap, declared or streamed", async () => {
    const big = "x".repeat(3 * 1024 * 1024);
    const declared = fakeShow(() => new Response("{}", { headers: { "content-length": String(big.length) } }));
    expect(await askToolSupport(OLLAMA, "m", declared.fetchFn)).toBe("unknown");
    const streamed = fakeShow(() => new Response(JSON.stringify({ capabilities: ["tools"], license: big })));
    expect(await askToolSupport(OLLAMA, "m", streamed.fetchFn)).toBe("unknown");
  });

  test("never asks a remote endpoint or a server that is not Ollama", async () => {
    const f = fakeShow(() => caps(["tools"]));
    const remote: EndpointConfig = { name: "ollama", baseUrl: "https://example.com/v1", loopback: false, profile: "ollama" };
    const generic: EndpointConfig = { ...OLLAMA, name: "lmstudio", profile: "generic" };
    expect(await askToolSupport(remote, "m", f.fetchFn)).toBe("unknown");
    expect(await askToolSupport(generic, "m", f.fetchFn)).toBe("unknown");
    expect(f.calls).toHaveLength(0);
  });

  test("an aborted signal stops the request", async () => {
    const ctrl = new AbortController();
    const fetchFn: FetchFn = (_u, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    const pending = askToolSupport(OLLAMA, "m", fetchFn, ctrl.signal);
    ctrl.abort();
    expect(await pending).toBe("unknown");
  });
});

describe("BrainToolDetector", () => {
  const quiet = (): void => {};

  test("a tool-capable local brain: tools turn on and the brain is rebuilt once", async () => {
    const f = fakeShow(() => caps(["completion", "tools"]));
    let rebuilt = 0;
    const d = new BrainToolDetector({ env: ENV, fetchFn: f.fetchFn, onSupported: () => rebuilt++, log: quiet });
    expect(roleTarget("brain", ENV).tools).toBe(false);
    d.kick();
    d.kick();
    await d.settled();
    expect(f.calls).toHaveLength(1);
    expect(rebuilt).toBe(1);
    expect(roleTarget("brain", ENV).tools).toBe(true);
    d.kick();
    await d.settled();
    expect(f.calls).toHaveLength(1);
    expect(rebuilt).toBe(1);
  });

  test("a model that cannot call tools stays without them, is not rebuilt, and is not asked again", async () => {
    const f = fakeShow(() => caps(["completion"]));
    let rebuilt = 0;
    const d = new BrainToolDetector({ env: ENV, fetchFn: f.fetchFn, onSupported: () => rebuilt++, log: quiet });
    d.kick();
    await d.settled();
    d.kick();
    await d.settled();
    expect(f.calls).toHaveLength(1);
    expect(rebuilt).toBe(0);
    expect(detectedToolSupport(OLLAMA, "gemma4:e4b")).toBe(false);
    expect(roleTarget("brain", ENV).tools).toBe(false);
  });

  test("Ollama not running yet: asks again after the retry gap, not before", async () => {
    let up = false;
    const f = fakeShow(() => (up ? caps(["tools"]) : Promise.reject(new TypeError("refused"))));
    let now = 1_000;
    let rebuilt = 0;
    const d = new BrainToolDetector({ env: ENV, fetchFn: f.fetchFn, onSupported: () => rebuilt++, now: () => now, retryMs: 15_000, log: quiet });
    d.kick();
    await d.settled();
    expect(f.calls).toHaveLength(1);
    now += 14_999;
    d.kick();
    await d.settled();
    expect(f.calls).toHaveLength(1);
    up = true;
    now += 1;
    d.kick();
    await d.settled();
    expect(f.calls).toHaveLength(2);
    expect(rebuilt).toBe(1);
  });

  test("a newly chosen model is asked at once, whatever the retry gap", async () => {
    const f = fakeShow(() => Promise.reject(new TypeError("refused")));
    const env: Record<string, string | undefined> = { ...ENV };
    const d = new BrainToolDetector({ env, fetchFn: f.fetchFn, onSupported: () => {}, now: () => 0, log: quiet });
    d.kick();
    await d.settled();
    env["AGENTIC_MODEL_BRAIN"] = "openai-compat:qwen3:8b@ollama";
    d.kick();
    await d.settled();
    expect(f.calls.map((c) => JSON.parse(String(c.init?.body)) as unknown)).toEqual([{ model: "gemma4:e4b" }, { model: "qwen3:8b" }]);
  });

  test("the model changed while a request was in flight: the new model is asked as soon as it ends", async () => {
    const env: Record<string, string | undefined> = { ...ENV };
    const asked: string[] = [];
    let release: (r: Response) => void = () => {};
    const fetchFn: FetchFn = (_url, init) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      asked.push(model);
      if (asked.length === 1) return new Promise<Response>((resolve) => (release = resolve));
      return Promise.resolve(caps(["tools"]));
    };
    let rebuilt = 0;
    const d = new BrainToolDetector({ env, fetchFn, onSupported: () => rebuilt++, log: quiet });
    d.kick();
    env["AGENTIC_MODEL_BRAIN"] = "openai-compat:qwen3:8b@ollama";
    d.kick();
    release(caps(["completion"]));
    await d.settled();
    expect(asked).toEqual(["gemma4:e4b", "qwen3:8b"]);
    expect(detectedToolSupport(OLLAMA, "gemma4:e4b")).toBe(false);
    expect(roleTarget("brain", env).tools).toBe(true);
    expect(rebuilt).toBe(1);
  });

  test("asks nothing when the user set AGENTIC_MODEL_TOOLS, for the offline agent, a cloud brain, or a non-Ollama server", async () => {
    const f = fakeShow(() => caps(["tools"]));
    const envs: Record<string, string | undefined>[] = [
      { ...ENV, AGENTIC_MODEL_TOOLS: "1" },
      { ...ENV, AGENTIC_MODEL_TOOLS: "0" },
      { ...ENV, LLM_PROVIDER: "mock" },
      { ...ENV, LLM_PROVIDER: undefined },
      { LLM_PROVIDER: "llm" },
      { LLM_PROVIDER: "llm", AGENTIC_MODEL_BRAIN: "openai-compat:m@lmstudio", AGENTIC_PROVIDER_LMSTUDIO_BASE_URL: "http://127.0.0.1:1234/v1" },
      { ...ENV, AGENTIC_PROVIDER_OLLAMA_BASE_URL: "https://ollama.example.com/v1" },
    ];
    for (const env of envs) {
      const d = new BrainToolDetector({ env, fetchFn: f.fetchFn, onSupported: () => {}, log: quiet });
      d.kick();
      await d.settled();
    }
    expect(f.calls).toHaveLength(0);
  });

  test("a rebuild that throws is tried again on the next kick, without a second request", async () => {
    const f = fakeShow(() => caps(["tools"]));
    let attempts = 0;
    const d = new BrainToolDetector({
      env: ENV,
      fetchFn: f.fetchFn,
      onSupported: () => {
        attempts++;
        if (attempts === 1) throw new Error("boom");
      },
      log: quiet,
    });
    const errors: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      d.kick();
      await d.settled();
      d.kick();
      await d.settled();
    } finally {
      console.error = orig;
    }
    expect(attempts).toBe(2);
    expect(f.calls).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  test("stop: a request in flight is aborted and changes nothing; later kicks do nothing", async () => {
    let rebuilt = 0;
    const calls: string[] = [];
    const fetchFn: FetchFn = (url, init) => {
      calls.push(url);
      return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    };
    const d = new BrainToolDetector({ env: ENV, fetchFn, onSupported: () => rebuilt++, log: quiet });
    d.kick();
    d.stop();
    await d.settled();
    d.kick();
    await d.settled();
    expect(calls).toHaveLength(1);
    expect(rebuilt).toBe(0);
    expect(detectedToolSupport(OLLAMA, "gemma4:e4b")).toBeUndefined();
  });

  test("asked about one model: another model does not rebuild the brain, the brain's own does", async () => {
    let rebuilt = 0;
    const d = new BrainToolDetector({ env: ENV, fetchFn: fakeShow(() => caps(["tools"])).fetchFn, onSupported: () => rebuilt++, log: quiet });
    const other = { ...ENV, AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama" };
    expect(await d.supportOf(other)).toBe("yes");
    expect([roleTarget("brain", other).tools, rebuilt]).toStrictEqual([true, 0]);
    expect(await d.supportOf(ENV)).toBe("yes");
    expect(rebuilt).toBe(1);
  });

  test("asked about one model: no connection is unknown, an answer without tools is no", async () => {
    const ask = (reply: () => Response | Promise<Response>): Promise<string> =>
      new BrainToolDetector({ env: ENV, fetchFn: fakeShow(reply).fetchFn, onSupported: quiet, log: quiet }).supportOf(ENV);
    expect(await ask(() => Promise.reject(new TypeError("refused")))).toBe("unknown");
    expect(await ask(() => new Response(null, { status: 503 }))).toBe("unknown");
    expect(await ask(() => new Response(null, { status: 429 }))).toBe("unknown");
    const cut = new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode("{")); c.error(new Error("cut")); } });
    expect(await ask(() => new Response(cut))).toBe("unknown");
    expect(await ask(() => Response.json({ license: "x" }))).toBe("no");
    expect(await ask(() => new Response(null, { status: 408 }))).toBe("unknown");
    for (const status of [400, 401, 403, 404, 405]) expect(await ask(() => new Response(null, { status }))).toBe("no");
    expect(await ask(() => caps(["completion"]))).toBe("no");
    expect(await ask(() => caps(["tools"]))).toBe("no");
  });
});
