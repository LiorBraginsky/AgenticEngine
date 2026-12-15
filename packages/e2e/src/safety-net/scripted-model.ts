/**
 * The scripted model of the safety net: an OpenAI-compatible chat endpoint on loopback, set up in
 * settings.json the way a user adds a local model. It records every request the daemon sends
 * (messages, offered tools, auth header) and answers from a script the scenario gives it, so what
 * the daemon put in front of the model and what came back are both observable.
 *
 * Nothing leaves the machine: it binds 127.0.0.1 on an ephemeral port.
 */

export interface SeenMessage {
  role: string;
  content: string;
  toolCalls: { name: string; arguments: string }[];
}

export interface SeenTool {
  name: string;
  description: string;
  parameters: unknown;
}

export interface SeenRequest {
  model: string;
  stream: boolean;
  messages: SeenMessage[];
  tools: SeenTool[];
  authorization: string | null;
}

export type ModelReply =
  | { text: string }
  | { toolCalls: { name: string; arguments: Record<string, unknown> }[] };

export type Script = (req: SeenRequest, index: number) => ModelReply | Promise<ModelReply>;

type RawMessage = { role?: unknown; content?: unknown; tool_calls?: unknown };
type RawTool = { function?: { name?: unknown; description?: unknown; parameters?: unknown } };

function text(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === "object" && p !== null && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join("");
  }
  return "";
}

function seen(body: Record<string, unknown>, authorization: string | null): SeenRequest {
  const messages = (Array.isArray(body.messages) ? (body.messages as RawMessage[]) : []).map((m) => ({
    role: typeof m.role === "string" ? m.role : "?",
    content: text(m.content),
    toolCalls: (Array.isArray(m.tool_calls) ? (m.tool_calls as { function?: { name?: unknown; arguments?: unknown } }[]) : []).map((c) => ({
      name: String(c.function?.name ?? ""),
      arguments: String(c.function?.arguments ?? ""),
    })),
  }));
  const tools = (Array.isArray(body.tools) ? (body.tools as RawTool[]) : []).map((t) => ({
    name: String(t.function?.name ?? ""),
    description: String(t.function?.description ?? ""),
    parameters: t.function?.parameters ?? null,
  }));
  return { model: String(body.model ?? ""), stream: body.stream !== false, messages, tools, authorization };
}

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

const USAGE = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };

function answer(reply: ModelReply, stream: boolean): Response {
  if ("text" in reply) {
    if (!stream) {
      return Response.json({ id: "s", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message: { role: "assistant", content: reply.text }, finish_reason: "stop" }], usage: USAGE });
    }
    const body = chunk({ role: "assistant", content: reply.text }, null) + chunk({}, "stop") + "data: [DONE]\n\n";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }
  const calls = reply.toolCalls.map((c, i) => ({ index: i, id: `call_${i}_${c.name}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } }));
  if (!stream) {
    return Response.json({ id: "s", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: calls }, finish_reason: "tool_calls" }], usage: USAGE });
  }
  const body = chunk({ role: "assistant", tool_calls: calls }, null) + chunk({}, "tool_calls") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

export class ScriptedModel {
  readonly requests: SeenRequest[] = [];
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(private script: Script) {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (req.method !== "POST" || !path.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
        const body = (await req.json()) as Record<string, unknown>;
        const s = seen(body, req.headers.get("authorization"));
        const index = this.requests.length;
        this.requests.push(s);
        return answer(await this.script(s, index), s.stream);
      },
    });
  }

  /** The base URL to put in settings.json (an OpenAI-compatible endpoint on loopback). */
  get baseUrl(): string {
    return `http://127.0.0.1:${this.server.port}/v1`;
  }

  /** Replace the script (the next request is answered by it). */
  setScript(script: Script): void {
    this.script = script;
  }

  /** The streamed (chat) requests: the brain's turns. */
  chats(): SeenRequest[] {
    return this.requests.filter((r) => r.stream);
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }
}

/** The last user message's text in a request. */
export function lastUserText(req: SeenRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i--) if (req.messages[i]!.role === "user") return req.messages[i]!.content;
  return "";
}

/** True when the request already carries a tool result (the model's second step in a turn). */
export function hasToolResult(req: SeenRequest): boolean {
  const last = req.messages[req.messages.length - 1];
  return last?.role === "tool";
}
