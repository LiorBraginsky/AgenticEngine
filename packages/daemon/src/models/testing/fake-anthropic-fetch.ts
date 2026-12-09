/**
 * Test support: a fake Anthropic HTTP endpoint behind the REAL adapter stack
 * (ModelClient → AI SDK → @ai-sdk/anthropic → fetch). Tests script responses in
 * the Anthropic Messages shape and assert on the REAL request body the adapter
 * sends (`messages.create`'s `params` = the parsed HTTP JSON body).
 *
 * Only the network is faked; nothing under test is mocked out.
 */

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };

export interface FakeAnthropicResponse {
  content: Block[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}

/** Same shape as the pre-S1 fake Anthropic SDK clients the tests already build. */
export interface FakeAnthropicClient {
  messages: { create: (params: unknown) => Promise<FakeAnthropicResponse> | FakeAnthropicResponse };
}

export interface FakeFetchHooks {
  /** Sees the `x-api-key` header of every request (asserts which key reached the network). */
  onApiKey?: (key: string | null) => void;
}

function sse(events: Array<[string, unknown]>): string {
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

function toSse(r: FakeAnthropicResponse): string {
  const u = r.usage ?? {};
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_fake",
          type: "message",
          role: "assistant",
          model: "fake",
          content: [],
          stop_reason: null,
          usage: {
            input_tokens: u.input_tokens ?? 0,
            output_tokens: 0,
            cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
            cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
          },
        },
      },
    ],
  ];
  r.content.forEach((b, index) => {
    if (b.type === "text") {
      events.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }]);
      if (b.text) events.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: b.text } }]);
    } else {
      events.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } }]);
      events.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input ?? {}) } }]);
    }
    events.push(["content_block_stop", { type: "content_block_stop", index }]);
  });
  events.push(["message_delta", { type: "message_delta", delta: { stop_reason: r.stop_reason ?? "end_turn" }, usage: { output_tokens: u.output_tokens ?? 0 } }]);
  events.push(["message_stop", { type: "message_stop" }]);
  return sse(events);
}

/**
 * Build a `fetch` that answers like the Anthropic Messages API. If `create` throws
 * an error carrying a numeric `status`, the fetch returns that HTTP status with an
 * Anthropic error body; any other throw becomes a network failure.
 */
export function fakeAnthropicFetch(client: FakeAnthropicClient, hooks: FakeFetchHooks = {}): typeof globalThis.fetch {
  const f = async (_input: unknown, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    hooks.onApiKey?.(headers.get("x-api-key"));
    const params: unknown = JSON.parse(String(init?.body ?? "{}"));
    let response: FakeAnthropicResponse;
    try {
      response = await client.messages.create(params);
    } catch (err: unknown) {
      const status =
        err !== null && typeof err === "object" && "status" in err && typeof (err as { status: unknown }).status === "number"
          ? (err as { status: number }).status
          : undefined;
      if (status === undefined) throw err;
      const type = status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : "api_error";
      return new Response(JSON.stringify({ type: "error", error: { type, message: "fake" } }), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(toSse(response), { headers: { "content-type": "text/event-stream" } });
  };
  return f as typeof globalThis.fetch;
}

/** Adapter options that route a client-style fake through the real stack: fake key, no retries. */
export function fakeAnthropicOpts(
  client: FakeAnthropicClient,
  hooks: FakeFetchHooks = {},
): { fetch: typeof globalThis.fetch; maxRetries: 0; apiKey: string } {
  return { fetch: fakeAnthropicFetch(client, hooks), maxRetries: 0, apiKey: "sk-ant-test-fake" };
}

/** The text of a wire message's content: the AI SDK sends user content as text blocks. */
export function wireText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: unknown) => (b !== null && typeof b === "object" && "text" in b && typeof b.text === "string" ? b.text : ""))
    .join("");
}
