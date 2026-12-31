import type { LiveAdapter, LiveEvent } from "../live.js";
import { openLine } from "./line.js";
import { b64, pcmOf, to24k, z } from "./wire.js";

const Tagged = z.object({ engine_tag: z.string().optional() }).nullish();
const Frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.updated") }),
  z.object({ type: z.literal("input_audio_buffer.speech_started"), item_id: z.string() }),
  z.object({ type: z.literal("input_audio_buffer.speech_stopped"), item_id: z.string() }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.delta"), item_id: z.string(), delta: z.string().max(20_000) }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.completed"), item_id: z.string(), transcript: z.string().max(20_000) }),
  z.object({ type: z.literal("response.created"), response: z.object({ id: z.string(), metadata: Tagged }) }),
  z.object({ type: z.literal("response.output_audio.delta"), response_id: z.string(), delta: z.string() }),
  z.object({ type: z.literal("response.output_audio_transcript.delta"), response_id: z.string(), delta: z.string().max(20_000) }),
  z.object({ type: z.literal("response.done"), response: z.object({ id: z.string(), status: z.string() }) }),
  z.object({ type: z.literal("error"), error: z.object({ code: z.string().nullish() }) }),
]);

const READ = "You are a text reader. Read the user message aloud exactly. Add, drop and translate nothing.";

export const openaiRealtime: LiveAdapter = {
  guarantees: { unasked: "never", words: "read", tie: "id", endMark: true, reportsWords: true, userStart: "event", wordsDuringSpeech: false, turnEnd: "event", hears: "recogniser", cancel: "by-ref" },
  limits: { maxOpenMs: 60 * 60_000, quietCloseMs: 0, leadHoldMs: 0, ownWaitMs: 0, noSoundMs: 8_000, phraseQuietMs: 0, seedTurns: 0, openUsdPerMin: null, usdPerSay: 0, listed: [] },
  model: "gpt-realtime-2.1-mini",
  async open({ model, voice, langs }, call, on) {
    const tags = new Map<string, string>();
    const tagged = (ref: string): { ref: string; tag?: string } => {
      const tag = tags.get(ref);
      return tag === undefined ? { ref } : { ref, tag };
    };
    const session = (languages: readonly string[]): unknown => ({
      type: "session.update",
      session: {
        type: "realtime", model, output_modalities: ["audio"], tools: [],
        audio: {
          input: { format: { type: "audio/pcm", rate: 24_000 }, transcription: { model: "gpt-transcribe", languages }, turn_detection: { type: "semantic_vad", create_response: false, interrupt_response: false } },
          output: { format: { type: "audio/pcm", rate: 24_000 }, voice },
        },
      },
    });
    const line = await openLine(call, {
      host: "wss://api.openai.com",
      path: "/v1/realtime",
      headers: { Authorization: `Bearer ${call.key}` },
      frame: Frame,
      setup: [session(langs)],
      ready: (f) => f.type === "session.updated",
      closed: (why) => on({ kind: "closed", why }),
      on: (f) => {
        const ev = ((): LiveEvent | undefined => {
          switch (f.type) {
            case "input_audio_buffer.speech_started": return { kind: "user-start", phrase: f.item_id };
            case "input_audio_buffer.speech_stopped": return { kind: "user-end", phrase: f.item_id };
            case "conversation.item.input_audio_transcription.delta": return { kind: "user-words", phrase: f.item_id, text: f.delta, how: "more", final: false };
            case "conversation.item.input_audio_transcription.completed": return { kind: "user-words", phrase: f.item_id, text: f.transcript, how: "so-far", final: true };
            case "response.output_audio.delta": return { kind: "sound", ...tagged(f.response_id), pcm: pcmOf(f.delta) };
            case "response.output_audio_transcript.delta": return { kind: "words", ...tagged(f.response_id), text: f.delta };
            case "response.done": return { kind: "done", ...tagged(f.response.id), ok: f.response.status === "completed" };
            case "error": return f.error.code === "session_expired" ? { kind: "closed", why: "expired" } : undefined;
            case "response.created": {
              const tag = f.response.metadata?.engine_tag;
              if (tag !== undefined) tags.set(f.response.id, tag);
              return undefined;
            }
            default: return undefined;
          }
        })();
        if (ev) on(ev);
      },
    });
    return {
      mic: (pcm) => line.send({ type: "input_audio_buffer.append", audio: b64(to24k(pcm)) }),
      say: (tag, { text }) =>
        line.send({ type: "response.create", response: { conversation: "none", output_modalities: ["audio"], tools: [], metadata: { engine_tag: tag }, instructions: READ, input: [{ type: "message", role: "user", content: [{ type: "input_text", text }] }] } }),
      cancel: (ref) => ref && line.send({ type: "response.cancel", response_id: ref }),
      forget: () => line.send({ type: "input_audio_buffer.clear" }),
      hints: (languages) => line.send(session(languages)),
      close: () => line.close(),
    };
  },
};
