import type { Dialect } from "../fake/dialects.js";
import { DIALECTS } from "../fake/dialects.js";
import type { LiveAdapter } from "../live.js";
import { gptLive } from "../vendors/gpt-live.js";
import { grokVoice } from "../vendors/grok-voice.js";
import { OPENROUTER_LINE, openRouterLive, openRouterPath } from "../vendors/openrouter.js";

export interface TrialLine {
  id: string;
  title: string;
  who: string;
  about: string;
  secret: "MODEL_XAI_API_KEY" | "COMPAT_OPENROUTER_API_KEY";
  adapter: LiveAdapter;
  voice: string;
  langs: readonly string[];
  url?: string;
  probe?: true;
  fake: Dialect;
}

type Json = Record<string, unknown>;
const at = (v: unknown, ...path: (string | number)[]): unknown => path.reduce<unknown>((o, k) => (o as Json | undefined)?.[k as string], v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const overOpenRouter = (adapter: LiveAdapter, byTool: boolean): Dialect => ({
  ...DIALECTS["BOUND-READ"],
  vendor: "openrouter",
  adapter,
  parallel: false,
  read: (f) => {
    const type = str(f["type"]);
    if (type === "session.update") return { kind: "setup", seed: [] };
    if (type === "response.create" && !byTool) return { kind: "say", text: /<text>([^]*)<\/text>/.exec(str(at(f, "response", "instructions")))?.[1] ?? "" };
    if (type === "conversation.item.create" && byTool) return { kind: "say", text: str(at(f, "item", "output")) || str(at(f, "item", "content", 0, "text")).replace(/^.*?word for word: /, "") };
    if (type === "response.cancel") return { kind: "cancel" };
    return { kind: "other", type };
  },
  hello: () => [{ type: "session.created" }, { type: "session.updated" }],
  replyStart: (ref) => [{ type: "response.created", response: { id: ref } }],
  told: (ref, piece) => (byTool ? [] : [{ type: "response.output_audio_transcript.delta", response_id: ref, delta: piece }]),
  wantsAnswer: () => (byTool ? [{ type: "response.function_call_arguments.done", call_id: "call-1", name: "ask_engine", arguments: "{}" }] : []),
  usage: (usd) => [{ type: "openrouter.session.cost", cost_dollars: usd }],
});

const openai = openRouterLive({
  model: "openai/gpt-realtime-2.1-mini", speaks: "by-instruction", usdPerMin: 0.05, unasked: "never",
  input: { turn_detection: { type: "semantic_vad", create_response: false, interrupt_response: false }, transcription: { model: "gpt-transcribe" } },
});
const grok = openRouterLive({
  model: "x-ai/grok-voice", speaks: "by-instruction", usdPerMin: 0.08, unasked: "after-turn",
  input: { turn_detection: { type: "server_vad", silence_duration_ms: 700, create_response: false }, transcription: {} },
});
const gemini = openRouterLive({ model: "google/gemini-3.8-live", speaks: "by-tool", usdPerMin: 0.05, unasked: "after-turn", input: { transcription: {} } });
const live = { ...gptLive, model: "openai/gpt-live-1.2" };

export const LINES: readonly TrialLine[] = [
  { id: "grok-direct", title: "Grok Voice, напряму", who: "xAI", about: "Твій ключ Grok. Говорить точно текст Engine.", secret: "MODEL_XAI_API_KEY", adapter: grokVoice, voice: "eve", langs: [], fake: DIALECTS["ORDER-EXACT"] },
  { id: "grok-openrouter", title: "Grok Voice через OpenRouter", who: "OpenRouter і xAI", about: "Той самий голос, інша дорога. Текст Engine читає за проханням.", secret: "COMPAT_OPENROUTER_API_KEY", adapter: grok, voice: "eve", langs: [], probe: true, fake: overOpenRouter(grok, false) },
  { id: "openai-openrouter", title: "OpenAI Realtime mini через OpenRouter", who: "OpenRouter і OpenAI", about: "Сама не має відповідати. Текст Engine читає за проханням.", secret: "COMPAT_OPENROUTER_API_KEY", adapter: openai, voice: "marin", langs: [], fake: overOpenRouter(openai, false) },
  { id: "gemini-openrouter", title: "Gemini Live через OpenRouter", who: "OpenRouter і Google", about: "Може переказати своїми словами або відповісти сама.", secret: "COMPAT_OPENROUTER_API_KEY", adapter: gemini, voice: "default", langs: [], fake: overOpenRouter(gemini, true) },
  { id: "gpt-live-openrouter", title: "GPT-Live через OpenRouter", who: "OpenRouter і OpenAI", about: "Може переказати своїми словами або відповісти сама.", secret: "COMPAT_OPENROUTER_API_KEY", adapter: live, voice: "marin", langs: ["en", "uk"], url: `${OPENROUTER_LINE}${openRouterPath(live.model)}`, fake: { ...DIALECTS["WINDOW-NOEND"], adapter: live } },
];
