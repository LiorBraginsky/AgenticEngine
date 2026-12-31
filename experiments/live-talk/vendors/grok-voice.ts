import type { LiveAdapter, LiveEvent } from "../live.js";
import { openLine } from "./line.js";
import { b64, pcmOf, to24k, z } from "./wire.js";

const Frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.updated") }),
  z.object({ type: z.literal("input_audio_buffer.speech_started"), item_id: z.string().optional() }),
  z.object({ type: z.literal("input_audio_buffer.speech_stopped"), item_id: z.string().optional() }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.updated"), item_id: z.string().optional(), transcript: z.string().max(20_000) }),
  z.object({ type: z.literal("conversation.item.input_audio_transcription.completed"), item_id: z.string().optional(), transcript: z.string().max(20_000) }),
  z.object({ type: z.literal("response.created"), response: z.object({ id: z.string() }) }),
  z.object({ type: z.literal("response.output_audio.delta"), response_id: z.string(), delta: z.string() }),
  z.object({ type: z.literal("response.output_audio_transcript.delta"), response_id: z.string(), delta: z.string().max(20_000) }),
  z.object({ type: z.literal("response.done"), response: z.object({ id: z.string(), status: z.string(), usage: z.object({ billable_audio_seconds: z.number().optional() }).nullish() }) }),
  z.object({ type: z.literal("error"), error: z.object({ type: z.string().nullish() }) }),
]);

const USD_PER_MIN = 0.08;
const phraseOf = (id: string | undefined): { phrase?: string } => (id === undefined ? {} : { phrase: id });

export const grokVoice: LiveAdapter = {
  guarantees: { unasked: "after-turn", words: "exact", tie: "order", endMark: true, reportsWords: true, userStart: "event", wordsDuringSpeech: true, turnEnd: "event", hears: "recogniser", cancel: "current" },
  limits: { maxOpenMs: 120 * 60_000, quietCloseMs: 0, leadHoldMs: 400, ownWaitMs: 600, noSoundMs: 8_000, phraseQuietMs: 0, seedTurns: 0, openUsdPerMin: USD_PER_MIN, usdPerSay: 0.004, listed: ["en", "ru"] },
  model: "grok-voice-3.0",
  async open({ voice, langs }, call, on) {
    let stopped = false;
    const session = (languages: readonly string[]): unknown => ({
      type: "session.update",
      session: {
        instructions: "Never answer. Stay silent.", reasoning: { effort: "none" }, voice, turn_detection: { type: "server_vad", silence_duration_ms: 700 },
        audio: {
          input: { format: { type: "audio/pcm", rate: 24_000 }, transcription: { model: "grok-transcribe", ...(languages[0] ? { language_hint: languages[0] } : {}) } },
          output: { format: { type: "audio/pcm", rate: 24_000 } },
        },
      },
    });
    const line = await openLine(call, {
      host: "wss://api.x.ai",
      path: "/v1/realtime",
      headers: { Authorization: `Bearer ${call.key}` },
      frame: Frame,
      setup: [session(langs)],
      ready: (f) => f.type === "session.updated",
      closed: (why) => on({ kind: "closed", why }),
      on: (f) => {
        const ev = ((): LiveEvent | undefined => {
          switch (f.type) {
            case "input_audio_buffer.speech_started":
              stopped = false;
              return { kind: "user-start", ...phraseOf(f.item_id) };
            case "input_audio_buffer.speech_stopped":
              stopped = true;
              return { kind: "user-end", ...phraseOf(f.item_id) };
            case "conversation.item.input_audio_transcription.updated": return { kind: "user-words", ...phraseOf(f.item_id), text: f.transcript, how: "so-far", final: false };
            case "conversation.item.input_audio_transcription.completed": return { kind: "user-words", ...phraseOf(f.item_id), text: f.transcript, how: "so-far", final: stopped };
            case "response.output_audio.delta": return { kind: "sound", ref: f.response_id, pcm: pcmOf(f.delta) };
            case "response.output_audio_transcript.delta": return { kind: "words", ref: f.response_id, text: f.delta };
            case "response.done": {
              const seconds = f.response.usage?.billable_audio_seconds;
              if (seconds !== undefined) on({ kind: "meter", usd: (seconds / 60) * USD_PER_MIN });
              return { kind: "done", ref: f.response.id, ok: f.response.status === "completed" };
            }
            case "error": return f.error.type === "max_duration" ? { kind: "closed", why: "expired" } : undefined;
            default: return undefined;
          }
        })();
        if (ev) on(ev);
      },
    });
    return {
      mic: (pcm) => line.send({ type: "input_audio_buffer.append", audio: b64(to24k(pcm)) }),
      say: (_tag, { text }) => line.send({ type: "conversation.item.create", item: { type: "force_message", role: "assistant", interruptible: true, content: [{ type: "output_text", text }] } }),
      cancel: () => line.send({ type: "response.cancel" }),
      forget: () => line.send({ type: "input_audio_buffer.clear" }),
      hints: (languages) => line.send(session(languages)),
      close: () => line.close(),
    };
  },
};
