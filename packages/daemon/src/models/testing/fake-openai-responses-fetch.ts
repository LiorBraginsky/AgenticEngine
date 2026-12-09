/**
 * Test support: a fake OpenAI Responses API (`POST /v1/responses`, stream) behind the REAL
 * adapter stack (ModelClient → AI SDK → @ai-sdk/openai → fetch). Tests script replies and
 * assert on the REAL request bodies the adapter sends. Only the network is faked.
 */

export type FakeResponsesReply =
  | { text: string; incomplete?: "max_output_tokens"; usage?: { input: number; output: number; cached?: number } }
  | { toolCalls: Array<{ name: string; args: unknown }>; usage?: { input: number; output: number } }
  | { status: number; body?: unknown }
  /** Some text, then `response.failed` with this error code (a plan limit arrives this way). */
  | { textThenFail: string; code: string }
  /** No output at all: the stream opens with an `error` or `response.failed` frame. */
  | { failFirst: "error" | "response.failed"; code: string }
  | { hang: true }
  | { networkError: true };

export interface FakeResponsesRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

function usageOf(u: { input: number; output: number; cached?: number }) {
  return {
    input_tokens: u.input,
    input_tokens_details: { cached_tokens: u.cached ?? 0 },
    output_tokens: u.output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: u.input + u.output,
  };
}

function toSse(r: Extract<FakeResponsesReply, { text: string } | { toolCalls: unknown }>, n: number): string {
  const id = `resp_${n}`;
  let out = sse("response.created", { response: { id, object: "response", created_at: 1, model: "fake", status: "in_progress" } });
  if ("toolCalls" in r) {
    r.toolCalls.forEach((c, i) => {
      const item = { type: "function_call", id: `fc_${n}_${i}`, call_id: `call_${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args), status: "completed" };
      out += sse("response.output_item.added", { output_index: i, item: { ...item, arguments: "", status: "in_progress" } });
      out += sse("response.function_call_arguments.delta", { item_id: item.id, output_index: i, delta: item.arguments });
      out += sse("response.output_item.done", { output_index: i, item });
    });
  } else {
    const item = { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [] };
    out += sse("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress" } });
    out += sse("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: r.text });
    out += sse("response.output_item.done", {
      output_index: 0,
      item: { ...item, content: [{ type: "output_text", text: r.text, annotations: [] }] },
    });
  }
  const incomplete = "incomplete" in r && r.incomplete ? { reason: r.incomplete } : null;
  out += sse(incomplete ? "response.incomplete" : "response.completed", {
    response: { id, object: "response", status: incomplete ? "incomplete" : "completed", incomplete_details: incomplete, usage: usageOf(r.usage ?? { input: 0, output: 0 }) },
  });
  return out;
}

/** Replies in order (the last one repeats); every request is recorded. */
export function fakeOpenAIResponsesFetch(replies: FakeResponsesReply[]): { fetch: typeof globalThis.fetch; requests: FakeResponsesRequest[] } {
  const requests: FakeResponsesRequest[] = [];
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
    if ("failFirst" in reply) {
      const id = `resp_${requests.length}`;
      const frame =
        reply.failFirst === "error"
          ? sse("error", { sequence_number: 1, code: reply.code, message: "fake failure", param: null })
          : sse("response.failed", {
              sequence_number: 1,
              response: { id, object: "response", status: "failed", error: { code: reply.code, message: "fake failure" }, incomplete_details: null },
            });
      return new Response(frame, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if ("textThenFail" in reply) {
      const id = `resp_${requests.length}`;
      const item = { type: "message", id: `msg_${requests.length}`, role: "assistant", status: "in_progress", content: [] };
      const out =
        sse("response.created", { response: { id, object: "response", created_at: 1, model: "fake", status: "in_progress" } }) +
        sse("response.output_item.added", { output_index: 0, item }) +
        sse("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: reply.textThenFail }) +
        sse("response.failed", {
          sequence_number: 4,
          response: { id, object: "response", status: "failed", error: { code: reply.code, message: "fake failure" }, incomplete_details: null, usage: usageOf({ input: 0, output: 0 }) },
        });
      return new Response(out, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if ("status" in reply) {
      return new Response(JSON.stringify(reply.body ?? { error: { message: "fake error", type: "fake", code: null } }), {
        status: reply.status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(toSse(reply, requests.length), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fetchImpl as typeof globalThis.fetch, requests };
}
