/**
 * Voice spike harness (roadmap Phase 1, ADR-0020). Spike lane: never merges to main.
 *
 * Loopback-only Bun server that:
 *  - serves the test page (bundled from index.html + app.ts),
 *  - creates OpenAI GPT-Live sessions (client delegation) from the browser's SDP offer,
 *  - relays a Gemini Live WebSocket so the Google key never reaches the page,
 *  - answers `ask_engine` with Claude over a SYNTHETIC memory (never Lior's real store).
 *
 * Keys come from the macOS Keychain, never from files or env:
 *   agentic-engine / ANTHROPIC_API_KEY   (the app's existing entry)
 *   agentic-voice-spike / openai
 *   agentic-voice-spike / google
 * Audio is never written to disk or logged. Only timings, transcripts of the test talk and
 * usage counters leave the page, and only when you press "Download results".
 */
import index from "./index.html";

const PORT = Number(process.env.SPIKE_PORT ?? 4317);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const RUN_TOKEN = crypto.randomUUID();

const OPENAI_LIVE_MODEL = process.env.SPIKE_OPENAI_MODEL ?? "gpt-live-1.1";
const GEMINI_MODEL = process.env.SPIKE_GEMINI_MODEL ?? "gemini-4-live";
const BRAIN_MODEL = process.env.SPIKE_BRAIN_MODEL ?? "claude-sonnet-5-5";

// --- secrets -------------------------------------------------------------------------------

const keyCache = new Map<string, string>();

async function keychain(service: string, account: string): Promise<string | null> {
  const id = `${service}/${account}`;
  const cached = keyCache.get(id);
  if (cached) return cached;
  const proc = Bun.spawn(["security", "find-generic-password", "-s", service, "-a", account, "-w"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const out = (await new Response(proc.stdout).text()).trim();
  if ((await proc.exited) !== 0 || !out) return null;
  keyCache.set(id, out);
  return out;
}

const anthropicKey = () => keychain("agentic-engine", "ANTHROPIC_API_KEY");
const openaiKey = () => keychain("agentic-voice-spike", "openai");
const googleKey = () => keychain("agentic-voice-spike", "google");

// --- the "engine": synthetic memory + Claude ----------------------------------------------

const SYNTHETIC_MEMORY = `Synthetic test memory (fake data for a voice spike):
- The user is Alex, a solo product designer working from a Mac in Kyiv.
- Tomorrow 10:00: call with Dana (client "Northwind") about the Q1 budget; Alex promised a revised estimate.
- Open tasks: send the Northwind invoice (due Friday), review the onboarding mockups, book a dentist.
- Alex prefers short answers and drafts emails in a friendly, direct tone.
- Last week Alex decided to stop taking new clients until February.`;

const BRAIN_SYSTEM = `You are the brain behind a realtime voice companion. A voice model talks to the user
and calls you when it needs memory, tools or reasoning. Transcripts may contain recognition mistakes.
The user may mix Ukrainian, Russian (surzhyk) and English, even inside one sentence; understand all of it.
Answer in the reply language the request names; if it names none, answer in the language of the request.
Return only what should be said: 1-3 short spoken sentences, no markdown, no lists.
The first sentence must be very short, at most 6 words ("Завтра о десятій.", "Got it."): speech starts as soon as it is complete.
In a Ukrainian or Russian answer use no English words except names (Northwind stays as is).
Keep one character in every language: the same calm, friendly assistant who refers to herself in the
feminine, addresses the user informally (ти in Ukrainian, ты in Russian), and never switches register.
The user speaks of himself in the masculine: use masculine forms for him (ти обіцяв, ты обещал),
feminine forms only for yourself (я записала, я запомнила).
Reminders, tasks and notes are simulated in this test: confirm them briefly as done, the same way in
every language. You cannot read mail, messages or a calendar beyond the memory below; say so briefly.
Ask a clarifying question at most once; if it goes unanswered, pick a sensible default and move on.
Answer only what was asked: do not repeat facts already said in the conversation unless asked again,
and ask a follow-up question only when the request cannot be done without it.

${SYNTHETIC_MEMORY}`;

type Turn = { role: "user" | "assistant"; text: string };

function brainRequest(question: string, history: Turn[], stream: boolean) {
  const transcript = history
    .slice(-12)
    .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
    .join("\n");
  return JSON.stringify({
    model: BRAIN_MODEL,
    stream,
    max_tokens: 600,
    // Lowest-latency settings: Sonnet 5.5 rejects "disabled" but accepts "between_tools" at effort <= high.
    thinking: { type: BRAIN_MODEL.startsWith("claude-sonnet-5-5") ? "between_tools" : "disabled" },
    output_config: { effort: "low" },
    system: BRAIN_SYSTEM,
    messages: [
      { role: "user", content: `Recent conversation:\n${transcript || "(none)"}\n\nTask from the voice model: ${question}` },
    ],
  });
}

// A sentence end, or a clause break once the chunk is long, so a long first sentence
// (a list, counting) does not hold back the first audio.
const SENTENCE_END = /^(.+?[.!?…])\s+|^(.{60,}?[,;:])\s+/s;

/** Streams Claude's answer and yields each sentence as soon as it is complete. */
async function* askEngineStream(question: string, history: Turn[]): AsyncGenerator<{ sentence: string; ms: number }> {
  const key = await anthropicKey();
  if (!key) throw new Error("Anthropic key missing in Keychain (agentic-engine / ANTHROPIC_API_KEY)");
  const started = performance.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: brainRequest(question, history, true),
  });
  if (!res.ok || !res.body) throw new Error(`Claude HTTP ${res.status}`);
  const decoder = new TextDecoder();
  let sse = "";
  let text = "";
  const reader = res.body.getReader();
  for (;;) {
    const { value: bytes, done } = await reader.read();
    if (done) break;
    sse += decoder.decode(bytes, { stream: true });
    let nl: number;
    while ((nl = sse.indexOf("\n")) >= 0) {
      const line = sse.slice(0, nl).trim();
      sse = sse.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      let ev: { type?: string; delta?: { type?: string; text?: string } };
      try {
        ev = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") text += ev.delta.text ?? "";
      let m: RegExpExecArray | null;
      while ((m = SENTENCE_END.exec(text))) {
        yield { sentence: (m[1] ?? m[2] ?? "").trim(), ms: Math.round(performance.now() - started) };
        text = text.slice(m[0].length);
      }
    }
  }
  if (text.trim()) yield { sentence: text.trim(), ms: Math.round(performance.now() - started) };
}

async function askEngine(question: string, history: Turn[]): Promise<{ answer: string; ms: number; usage: unknown }> {
  const key = await anthropicKey();
  if (!key) throw new Error("Anthropic key missing in Keychain (agentic-engine / ANTHROPIC_API_KEY)");
  const started = performance.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: brainRequest(question, history, false),
  });
  const ms = Math.round(performance.now() - started);
  if (!res.ok) throw new Error(`Claude HTTP ${res.status}`);
  const body = (await res.json()) as { content?: { type: string; text?: string }[]; usage?: unknown };
  const answer = (body.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join(" ")
    .trim();
  return { answer, ms, usage: body.usage };
}

// --- request guards --------------------------------------------------------------------------

function guard(req: Request): Response | null {
  const origin = req.headers.get("origin");
  if (origin !== ORIGIN) return Response.json({ error: "bad origin" }, { status: 403 });
  const token = req.headers.get("x-spike-token") ?? new URL(req.url).searchParams.get("t");
  if (token !== RUN_TOKEN) return Response.json({ error: "bad token" }, { status: 401 });
  return null;
}

async function readJson(req: Request, limit = 128 * 1024): Promise<unknown> {
  const text = await req.text();
  if (text.length > limit) throw new Error("body too large");
  return JSON.parse(text);
}

function isString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function parseHistory(v: unknown): Turn[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (t): t is Turn =>
        typeof t === "object" &&
        t !== null &&
        ((t as Turn).role === "user" || (t as Turn).role === "assistant") &&
        typeof (t as Turn).text === "string",
    )
    .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }));
}

// --- vendor prompts ---------------------------------------------------------------------------

const VOICE_STYLE = `You are Jarvis, a warm, quick voice companion for a solo worker on a Mac.
Speak naturally and briefly, like a person, never read lists. Reply in the language the user speaks:
English, Ukrainian or Russian. You know nothing about the user's life, schedule, tasks, clients or
preferences yourself: for anything like that, or anything needing reasoning or writing, delegate to the
backend and then say its answer in your own words. Chit-chat you can answer yourself.`;

// --- server -----------------------------------------------------------------------------------

type GeminiSocketData = { kind: "gemini" | "local"; upstream?: WebSocket; history: Turn[]; pending: string[] };

const LOCAL_PIPELINE_URL = process.env.SPIKE_LOCAL_URL ?? "ws://127.0.0.1:4321";

const server = Bun.serve<GeminiSocketData>({
  hostname: "127.0.0.1",
  port: PORT,
  routes: {
    "/": index,

    "/api/status": {
      POST: async (req: Request) => {
        const denied = guard(req);
        if (denied) return denied;
        return Response.json({
          anthropic: Boolean(await anthropicKey()),
          openai: Boolean(await openaiKey()),
          google: Boolean(await googleKey()),
          models: { openai: OPENAI_LIVE_MODEL, gemini: GEMINI_MODEL, brain: BRAIN_MODEL },
        });
      },
    },

    "/api/ask_engine": {
      POST: async (req: Request) => {
        const denied = guard(req);
        if (denied) return denied;
        try {
          const body = (await readJson(req)) as { question?: unknown; history?: unknown };
          if (!isString(body.question)) return Response.json({ error: "question required" }, { status: 400 });
          return Response.json(await askEngine(body.question.slice(0, 4000), parseHistory(body.history)));
        } catch (err) {
          console.error("ask_engine failed:", err instanceof Error ? err.message : "unknown");
          return Response.json({ error: "ask_engine failed" }, { status: 502 });
        }
      },
    },

    "/api/ask_engine_stream": {
      POST: async (req: Request) => {
        const denied = guard(req);
        if (denied) return denied;
        const body = (await readJson(req)) as { question?: unknown; history?: unknown };
        if (!isString(body.question)) return Response.json({ error: "question required" }, { status: 400 });
        const question = body.question.slice(0, 4000);
        const history = parseHistory(body.history);
        const enc = new TextEncoder();
        // NDJSON: one {"sentence","ms"} line per finished sentence, then {"done":true}.
        const stream = new ReadableStream<Uint8Array>({
          async start(ctrl) {
            try {
              for await (const part of askEngineStream(question, history)) ctrl.enqueue(enc.encode(JSON.stringify(part) + "\n"));
              ctrl.enqueue(enc.encode(JSON.stringify({ done: true }) + "\n"));
            } catch (err) {
              console.error("ask_engine_stream failed:", err instanceof Error ? err.message : "unknown");
              ctrl.enqueue(enc.encode(JSON.stringify({ error: "ask_engine failed" }) + "\n"));
            }
            ctrl.close();
          },
        });
        return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
      },
    },

    "/api/openai/session": {
      POST: async (req: Request) => {
        const denied = guard(req);
        if (denied) return denied;
        const key = await openaiKey();
        if (!key) return Response.json({ error: "OpenAI key missing in Keychain" }, { status: 503 });
        try {
          const body = (await readJson(req)) as { sdp?: unknown };
          if (!isString(body.sdp)) return Response.json({ error: "sdp required" }, { status: 400 });
          const res = await fetch("https://api.openai.com/v1/live/sessions", {
            method: "POST",
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            body: JSON.stringify({
              session: { model: OPENAI_LIVE_MODEL, instructions: VOICE_STYLE, delegation: { type: "client" } },
              transport: { type: "webrtc", sdp: body.sdp },
            }),
          });
          const text = await res.text();
          if (!res.ok) console.error("OpenAI session failed:", res.status, text.slice(0, 500));
          return new Response(text, { status: res.status, headers: { "content-type": "application/json" } });
        } catch (err) {
          console.error("OpenAI session error:", err instanceof Error ? err.message : "unknown");
          return Response.json({ error: "session failed" }, { status: 502 });
        }
      },
    },
  },

  async fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws/gemini" || url.pathname === "/ws/local") {
      const denied = guard(req);
      if (denied) return denied;
      const kind = url.pathname === "/ws/local" ? "local" : "gemini";
      if (srv.upgrade(req, { data: { kind, history: [], pending: [] } })) return undefined;
      return new Response("upgrade failed", { status: 400 });
    }
    return new Response("not found", { status: 404 });
  },

  websocket: {
    maxPayloadLength: 1024 * 1024,
    async open(ws) {
      if (ws.data.kind === "local") {
        // Plain relay to the local Python pipeline; it calls back /api/ask_engine for the brain.
        const upstream = new WebSocket(LOCAL_PIPELINE_URL);
        ws.data.upstream = upstream;
        upstream.addEventListener("open", () => {
          upstream.send(
            JSON.stringify({
              // The same system prompt + synthetic memory, so a local brain is compared on equal terms.
              spikeConfig: { brainUrl: `${ORIGIN}/api/ask_engine_stream`, origin: ORIGIN, token: RUN_TOKEN, system: BRAIN_SYSTEM },
            }),
          );
          for (const msg of ws.data.pending.splice(0)) upstream.send(msg);
        });
        upstream.addEventListener("message", (ev) => ws.send(String(ev.data)));
        upstream.addEventListener("close", (ev) => {
          ws.send(JSON.stringify({ spikeClosed: { code: ev.code, reason: ev.reason.slice(0, 300) } }));
          ws.close();
        });
        upstream.addEventListener("error", () =>
          ws.send(JSON.stringify({ spikeError: `local pipeline not reachable at ${LOCAL_PIPELINE_URL}` })),
        );
        return;
      }
      const key = await googleKey();
      if (!key) {
        ws.send(JSON.stringify({ spikeError: "Google key missing in Keychain" }));
        ws.close();
        return;
      }
      const upstream = new WebSocket(
        `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(key)}`,
      );
      ws.data.upstream = upstream;
      upstream.addEventListener("open", () => {
        upstream.send(
          JSON.stringify({
            setup: {
              model: `models/${GEMINI_MODEL}`,
              generationConfig: { responseModalities: ["AUDIO"] },
              systemInstruction: { parts: [{ text: VOICE_STYLE }] },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              tools: [
                {
                  functionDeclarations: [
                    {
                      name: "ask_engine",
                      description:
                        "Ask the backend brain, which has the user's memory, schedule, tasks and tools. Pass the user's request as a self-contained question.",
                      parameters: {
                        type: "OBJECT",
                        properties: { question: { type: "STRING" } },
                        required: ["question"],
                      },
                    },
                  ],
                },
              ],
            },
          }),
        );
        for (const msg of ws.data.pending.splice(0)) upstream.send(msg);
      });
      upstream.addEventListener("message", async (ev) => {
        const raw = typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
        ws.send(raw);
        let msg: {
          toolCall?: { functionCalls?: { id: string; name: string; args?: { question?: unknown } }[] };
          serverContent?: { inputTranscription?: { text?: string }; outputTranscription?: { text?: string } };
        };
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        const sc = msg.serverContent;
        if (sc?.inputTranscription?.text) appendTurn(ws.data.history, "user", sc.inputTranscription.text);
        if (sc?.outputTranscription?.text) appendTurn(ws.data.history, "assistant", sc.outputTranscription.text);
        for (const call of msg.toolCall?.functionCalls ?? []) {
          const question = isString(call.args?.question) ? call.args.question : "";
          const t0 = performance.now();
          let response: Record<string, unknown>;
          try {
            const r = await askEngine(question, ws.data.history);
            response = { result: r.answer };
            ws.send(JSON.stringify({ spikeTool: { name: call.name, question, answer: r.answer, brainMs: r.ms } }));
          } catch (err) {
            response = { error: err instanceof Error ? err.message : "failed" };
            ws.send(JSON.stringify({ spikeTool: { name: call.name, question, error: true } }));
          }
          upstream.send(
            JSON.stringify({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response }] } }),
          );
          ws.send(JSON.stringify({ spikeToolDone: { ms: Math.round(performance.now() - t0) } }));
        }
      });
      upstream.addEventListener("close", (ev) => {
        ws.send(JSON.stringify({ spikeClosed: { code: ev.code, reason: ev.reason.slice(0, 300) } }));
        ws.close();
      });
      upstream.addEventListener("error", () => ws.send(JSON.stringify({ spikeError: "upstream error" })));
    },
    message(ws, message) {
      const text = typeof message === "string" ? message : new TextDecoder().decode(message);
      const up = ws.data.upstream;
      if (up && up.readyState === WebSocket.OPEN) up.send(text);
      else ws.data.pending.push(text);
    },
    close(ws) {
      ws.data.upstream?.close();
    },
  },
});

function appendTurn(history: Turn[], role: Turn["role"], text: string) {
  const last = history.at(-1);
  if (last && last.role === role) last.text += text;
  else history.push({ role, text });
  if (history.length > 40) history.splice(0, history.length - 40);
}

console.log(`Voice spike harness: ${ORIGIN}/#t=${RUN_TOKEN}`);
console.log(`Models: openai=${OPENAI_LIVE_MODEL} gemini=${GEMINI_MODEL} brain=${BRAIN_MODEL}`);
export { server };
