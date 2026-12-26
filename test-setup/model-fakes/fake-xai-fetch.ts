type Usage = { input: number; output: number; cached?: number; ticks?: number };

export type FakeXaiReply =
  | { text: string; usage?: Usage | "none" }
  | { toolCalls: Array<{ name: string; args: unknown }>; usage?: Usage }
  | { status: number; body?: unknown }
  | { failed: { code: string; message: string } };

export interface FakeXaiRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

export type FakeXaiModels = () => Response | Promise<Response>;

const sse = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

const wireUsage = (u: Usage): Record<string, unknown> => ({
  input_tokens: u.input,
  input_tokens_details: { cached_tokens: u.cached ?? 0 },
  output_tokens: u.output,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: u.input + u.output,
  ...(u.ticks !== undefined ? { cost_in_usd_ticks: u.ticks } : {}),
});

function stream(reply: Exclude<FakeXaiReply, { status: number }>, n: number): string {
  const response = { id: `resp_${n}`, object: "response", created_at: 1, model: "fake", output: [], incomplete_details: null };
  const start = sse("response.created", { response: { ...response, status: "in_progress" } });
  if ("failed" in reply) return start + sse("response.failed", { sequence_number: 1, response: { ...response, status: "failed", error: reply.failed } });
  const items =
    "toolCalls" in reply
      ? reply.toolCalls.map((c, i) => {
          const item = { type: "function_call", id: `fc_${n}_${i}`, call_id: `call_${n}_${i}`, name: c.name, arguments: JSON.stringify(c.args), status: "completed" };
          return (
            sse("response.output_item.added", { output_index: i, item: { ...item, arguments: "", status: "in_progress" } }) +
            sse("response.function_call_arguments.delta", { item_id: item.id, output_index: i, delta: item.arguments }) +
            sse("response.output_item.done", { output_index: i, item })
          );
        })
      : [
          sse("response.output_item.added", { output_index: 0, item: { type: "message", id: `msg_${n}`, role: "assistant", status: "in_progress", content: [] } }),
          ...(reply.text.match(/\S+\s*/g) ?? []).map((delta) => sse("response.output_text.delta", { item_id: `msg_${n}`, output_index: 0, content_index: 0, delta })),
          sse("response.output_item.done", {
            output_index: 0,
            item: { type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: reply.text, annotations: [] }] },
          }),
        ];
  if (reply.usage === "none") return start + items.join("");
  return start + items.join("") + sse("response.completed", { response: { ...response, status: "completed", usage: wireUsage(reply.usage ?? { input: 0, output: 0, ticks: 0 }) } });
}

export function fakeXaiFetch(replies: FakeXaiReply[], models: FakeXaiModels = () => Response.json({ data: [] })): { fetch: typeof globalThis.fetch; requests: FakeXaiRequest[]; listAsked: () => number } {
  const requests: FakeXaiRequest[] = [];
  let listAsked = 0;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/models")) {
      listAsked++;
      return models();
    }
    requests.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const reply = replies[Math.min(requests.length, replies.length) - 1]!;
    if ("status" in reply) return Response.json(reply.body ?? { code: "fake", error: "fake error" }, { status: reply.status });
    return new Response(stream(reply, requests.length), { headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fetchImpl as typeof globalThis.fetch, requests, listAsked: () => listAsked };
}
