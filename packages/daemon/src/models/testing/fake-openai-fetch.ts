/**
 * Test support: a fake OpenAI-compatible Chat Completions endpoint behind the REAL adapter
 * stack (ModelClient → AI SDK → @ai-sdk/openai-compatible → fetch). Tests script replies
 * and assert on the REAL request bodies and headers the adapter sends. Only the network is
 * faked. Mirrors fake-anthropic-fetch.ts.
 */

export type FakeOpenAIReply =
  | { text: string; finish?: "stop" | "length"; usage?: { prompt: number; completion: number } }
  | {
      toolCalls: Array<{ id: string; name: string; args: unknown }>;
      text?: string;
      usage?: { prompt: number; completion: number };
      /** Finish reason sent with the calls; default "tool_calls" (some Ollama versions send "stop"). */
      finish?: "tool_calls" | "stop";
    }
  | { status: number }
  /** Never answers until the request is aborted (timeouts). */
  | { hang: true }
  /** fetch itself rejects, like a refused connection. */
  | { networkError: true }
  /** A 200 SSE response with this exact body (malformed streams). */
  | { rawSse: string };

export interface FakeOpenAIRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  const c = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] };
  return `data: ${JSON.stringify(c)}\n\n`;
}

function toSse(r: Exclude<FakeOpenAIReply, { status: number } | { hang: true } | { networkError: true } | { rawSse: string }>): string {
  let out = "";
  if ("toolCalls" in r) {
    if (r.text) out += chunk({ role: "assistant", content: r.text }, null);
    r.toolCalls.forEach((c, index) => {
      out += chunk(
        { tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] },
        null,
      );
    });
    out += chunk({}, r.finish ?? "tool_calls");
  } else {
    out += chunk({ role: "assistant", content: r.text }, null);
    out += chunk({}, r.finish ?? "stop");
  }
  const u = r.usage ?? { prompt: 0, completion: 0 };
  out += `data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model: "fake", choices: [], usage: { prompt_tokens: u.prompt, completion_tokens: u.completion, total_tokens: u.prompt + u.completion } })}\n\n`;
  out += "data: [DONE]\n\n";
  return out;
}

/** Replies in order (the last one repeats); every request is recorded. */
export function fakeOpenAIFetch(replies: FakeOpenAIReply[]): { fetch: typeof globalThis.fetch; requests: FakeOpenAIRequest[] } {
  const requests: FakeOpenAIRequest[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url, headers: new Headers(init?.headers), body });
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!;
    if ("networkError" in reply) throw new TypeError("fetch failed: connection refused");
    if ("rawSse" in reply) return new Response(reply.rawSse, { status: 200, headers: { "content-type": "text/event-stream" } });
    if ("hang" in reply) {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    if ("status" in reply) {
      return new Response(JSON.stringify({ error: { message: "fake error", type: "fake" } }), {
        status: reply.status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(toSse(reply), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fetchImpl as typeof globalThis.fetch, requests };
}
