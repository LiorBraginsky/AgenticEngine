/**
 * Test support: a fake Gemini API (`:streamGenerateContent?alt=sse`) behind the REAL adapter
 * stack (ModelClient → AI SDK → @ai-sdk/google → fetch). Tests script replies and assert on
 * the REAL request bodies and headers the adapter sends. Only the network is faked.
 * Mirrors fake-openai-fetch.ts.
 */

export type FakeGoogleReply =
  | { text: string; finish?: "STOP" | "MAX_TOKENS"; usage?: { prompt: number; completion: number; cached?: number } }
  | {
      toolCalls: Array<{ name: string; args: unknown; thoughtSignature?: string }>;
      text?: string;
      usage?: { prompt: number; completion: number };
    }
  /** An HTTP error; `reason` goes into error.details like the real API (e.g. API_KEY_INVALID). */
  | { status: number; reason?: string }
  /** Never answers until the request is aborted (timeouts). */
  | { hang: true }
  /** fetch itself rejects, like a refused connection. */
  | { networkError: true };

export interface FakeGoogleRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function event(parts: unknown[], finish: string | null, usage?: { prompt: number; completion: number; cached?: number }): string {
  const c: Record<string, unknown> = {
    candidates: [{ content: { role: "model", parts }, index: 0, ...(finish ? { finishReason: finish } : {}) }],
  };
  if (usage) {
    c["usageMetadata"] = {
      promptTokenCount: usage.prompt,
      candidatesTokenCount: usage.completion,
      totalTokenCount: usage.prompt + usage.completion,
      ...(usage.cached ? { cachedContentTokenCount: usage.cached } : {}),
    };
  }
  return `data: ${JSON.stringify(c)}\r\n\r\n`;
}

function toSse(r: Extract<FakeGoogleReply, { text: string } | { toolCalls: unknown }>): string {
  const usage = r.usage ?? { prompt: 0, completion: 0 };
  if ("toolCalls" in r) {
    let out = r.text ? event([{ text: r.text }], null) : "";
    const parts = r.toolCalls.map((c) => ({
      functionCall: { name: c.name, args: c.args },
      ...(c.thoughtSignature ? { thoughtSignature: c.thoughtSignature } : {}),
    }));
    out += event(parts, "STOP", usage);
    return out;
  }
  return event([{ text: r.text }], r.finish ?? "STOP", usage);
}

/** Replies in order (the last one repeats); every request is recorded. */
export function fakeGoogleFetch(replies: FakeGoogleReply[]): { fetch: typeof globalThis.fetch; requests: FakeGoogleRequest[] } {
  const requests: FakeGoogleRequest[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url, headers: new Headers(init?.headers), body });
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!;
    if ("networkError" in reply) throw new TypeError("fetch failed: connection refused");
    if ("hang" in reply) {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    if ("status" in reply) {
      const details = reply.reason ? [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: reply.reason }] : [];
      return new Response(JSON.stringify({ error: { code: reply.status, message: "fake error", status: "FAKE", details } }), {
        status: reply.status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(toSse(reply), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fetchImpl as typeof globalThis.fetch, requests };
}
