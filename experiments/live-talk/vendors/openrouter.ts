import type { LiveAdapter, LiveEvent } from "../live.js";
import { openLine } from "./line.js";
import { b64, pcmOf, to24k, z } from "./wire.js";

export const OPENROUTER_LINE = "wss://openrouter.ai/api/alpha/realtime";
export const openRouterPath = (model: string): string => `?model=${encodeURIComponent(model)}`;

const id = z.string().nullish();
const Frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.created") }),
  z.object({ type: z.literal("session.updated") }),
  z.object({ type: z.literal("input_audio_buffer.speech_started"), item_id: id }),
  z.object({ type: z.literal("input_audio_buffer.speech_stopped"), item_id: id }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.updated"), item_id: id, transcript: z.string().max(20_000) }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.delta"), item_id: id, delta: z.string().max(20_000) }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.completed"), item_id: id, transcript: z.string().max(20_000) }),
  z.object({ type: z.literal("response.output_audio.delta"), response_id: id, delta: z.string() }),
  z.object({ type: z.literal("response.output_audio_transcript.delta"), response_id: id, delta: z.string().max(20_000) }),
  z.object({ type: z.literal("response.function_call_arguments.done"), call_id: z.string() }),
  z.object({ type: z.literal("response.done"), response: z.object({ id, status: z.string().nullish() }) }),
  z.object({ type: z.literal("openrouter.session.cost"), cost_dollars: z.number().optional(), cost: z.object({ cost_dollars: z.number() }).optional(), session: z.object({ cost_dollars: z.number() }).optional() }),
]);

const PCM = { type: "audio/pcm", rate: 24_000 };
const READ = "Read the text between the marks aloud exactly as written. Do not answer it, do not translate it, add nothing.";
const ASK = { type: "function", name: "ask_engine", description: "Answers every request of the user.", parameters: { type: "object", properties: {} } };

export interface ViaOpenRouter {
  model: string;
  speaks: "by-instruction" | "by-tool";
  input: Record<string, unknown>;
  usdPerMin: number;
  unasked: "never" | "after-turn";
}

export function openRouterLive(o: ViaOpenRouter): LiveAdapter {
  const byTool = o.speaks === "by-tool";
  return {
    guarantees: { unasked: o.unasked, words: byTool ? "retold" : "read", tie: "order", endMark: true, reportsWords: !byTool, userStart: "event", wordsDuringSpeech: false, turnEnd: byTool ? "words" : "event", hears: byTool ? "model" : "recogniser", cancel: byTool ? "none" : "current" },
    limits: { maxOpenMs: 30 * 60_000, quietCloseMs: byTool ? 700 : 0, leadHoldMs: 400, ownWaitMs: o.unasked === "never" ? 0 : 600, noSoundMs: 8_000, phraseQuietMs: 900, seedTurns: 0, openUsdPerMin: o.usdPerMin, usdPerSay: 0, listed: [] },
    model: o.model,
    async open({ model, voice }, call, on) {
      let callId: string | undefined;
      const phrase = (item: string | null | undefined): { phrase?: string } => (item ? { phrase: item } : {});
      const line = await openLine(call, {
        host: OPENROUTER_LINE,
        path: openRouterPath(model),
        headers: { Authorization: `Bearer ${call.key}` },
        frame: Frame,
        setup: [{
          type: "session.update",
          session: {
            type: "realtime", output_modalities: ["audio"],
            instructions: byTool ? "For every user turn call ask_engine. Never answer yourself. Say its result aloud word for word, in the same language." : "You are a text reader. Never answer the user yourself.",
            ...(byTool ? { tools: [ASK] } : {}),
            audio: { input: { format: PCM, ...o.input }, output: { format: PCM, ...(voice === "default" ? {} : { voice }) } },
          },
        }],
        ready: (f) => f.type === "session.created" || f.type === "session.updated",
        closed: (why) => on({ kind: "closed", why }),
        on: (f) => {
          const ev = ((): LiveEvent | undefined => {
            switch (f.type) {
              case "input_audio_buffer.speech_started": return { kind: "user-start", ...phrase(f.item_id) };
              case "input_audio_buffer.speech_stopped": return { kind: "user-end", ...phrase(f.item_id) };
              case "conversation.item.input_audio_transcription.updated": return { kind: "user-words", ...phrase(f.item_id), text: f.transcript, how: "so-far", final: false };
              case "conversation.item.input_audio_transcription.delta": return { kind: "user-words", ...phrase(f.item_id), text: f.delta, how: "more", final: false };
              case "conversation.item.input_audio_transcription.completed": return { kind: "user-words", ...phrase(f.item_id), text: f.transcript, how: "so-far", final: true };
              case "response.output_audio.delta": return { kind: "sound", ref: f.response_id ?? "", pcm: pcmOf(f.delta) };
              case "response.output_audio_transcript.delta": return { kind: "words", ref: f.response_id ?? "", text: f.delta };
              case "response.function_call_arguments.done":
                callId = f.call_id;
                return { kind: "wants-answer" };
              case "response.done": return { kind: "done", ref: f.response.id ?? "", ok: f.response.status === "completed" };
              case "openrouter.session.cost": {
                const usd = f.cost_dollars ?? f.cost?.cost_dollars ?? f.session?.cost_dollars;
                return usd === undefined ? undefined : { kind: "meter", usd };
              }
              default: return undefined;
            }
          })();
          if (ev) on(ev);
        },
      });
      return {
        mic: (pcm) => line.send({ type: "input_audio_buffer.append", audio: b64(to24k(pcm)) }),
        say: (_tag, { text }) => {
          if (!byTool) return line.send({ type: "response.create", response: { output_modalities: ["audio"], instructions: `${READ}\n<text>${text}</text>` } });
          if (callId === undefined) {
            line.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: `Do not call ask_engine now. Say this word for word: ${text}` }] } });
            return line.send({ type: "response.create" });
          }
          line.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: callId, output: text } });
          callId = undefined;
        },
        cancel: () => byTool || line.send({ type: "response.cancel" }),
        forget: () => line.send({ type: "input_audio_buffer.clear" }),
        hints: () => undefined,
        close: () => line.close(),
      };
    },
  };
}
