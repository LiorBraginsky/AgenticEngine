import type { LiveAdapter, LiveEvent } from "../live.js";
import { openLine } from "./line.js";
import { b64, pcmOf, to24k, z } from "./wire.js";

const Frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.started"), session: z.object({ id: z.string(), expires_at: z.number() }) }),
  z.object({ type: z.literal("session.input_transcript.delta"), delta: z.string().max(20_000) }),
  z.object({ type: z.literal("session.delegation.created"), delegation: z.object({ id: z.string() }) }),
  z.object({ type: z.literal("session.commentary.appended") }),
  z.object({ type: z.literal("session.output_audio.delta"), delta: z.string() }),
  z.object({ type: z.literal("session.output_transcript.delta"), delta: z.string().max(20_000) }),
  z.object({ type: z.literal("session.usage.updated"), usage: z.object({ seconds: z.number() }) }),
  z.object({ type: z.literal("session.closed"), reason: z.string() }),
]);

const USD_PER_MIN = 0.05;

export const gptLive: LiveAdapter = {
  guarantees: { unasked: "any-time", words: "retold", tie: "none", endMark: false, reportsWords: true, userStart: "words", wordsDuringSpeech: true, turnEnd: "words", hears: "model", cancel: "none" },
  limits: { maxOpenMs: 110 * 60_000, quietCloseMs: 700, leadHoldMs: 0, ownWaitMs: 0, noSoundMs: 8_000, phraseQuietMs: 900, seedTurns: 2, openUsdPerMin: USD_PER_MIN, usdPerSay: 0, listed: ["en"] },
  model: "gpt-live-1.2",
  async open({ model, voice, langs, seed }, call, on) {
    let delegation: string | null = null;
    let events = 0;
    let expiresAt = 0;
    const line = await openLine(call, {
      host: "wss://api.openai.com",
      path: "/v1/live/sessions",
      headers: { Authorization: `Bearer ${call.key}` },
      frame: Frame,
      setup: [{
        type: "session.start",
        session: {
          model, store: false, instructions: `Delegate every request. Never answer yourself. The user speaks: ${langs.join(", ")}.`, speech_eagerness: "low",
          audio: { format: { type: "audio/pcm", rate: 24_000 }, output: { voice } },
          delegation: { type: "client", acknowledgement_delay_ms: 800 },
          ...(seed.length > 0 ? { input: seed.map((s) => ({ role: s.from === "user" ? "user" : "assistant", text: s.text })) } : {}),
        },
      }],
      ready: (f) => {
        if (f.type === "session.started") expiresAt = f.session.expires_at * 1_000;
        return f.type === "session.started";
      },
      closed: (why) => on({ kind: "closed", why }),
      on: (f) => {
        const ev = ((): LiveEvent | undefined => {
          switch (f.type) {
            case "session.input_transcript.delta": return { kind: "user-words", text: f.delta, how: "more", final: false };
            case "session.delegation.created":
              delegation = f.delegation.id;
              line.send({ type: "session.thinking.append", event_id: `e${++events}`, delegation_id: delegation, content: "" });
              return { kind: "wants-answer" };
            case "session.output_audio.delta": return { kind: "sound", ref: "", pcm: pcmOf(f.delta) };
            case "session.output_transcript.delta": return { kind: "words", ref: "", text: f.delta };
            case "session.usage.updated": return { kind: "meter", usd: (f.usage.seconds / 60) * USD_PER_MIN };
            case "session.closed": return { kind: "closed", why: f.reason === "expired" ? "expired" : "failed" };
            default: return undefined;
          }
        })();
        if (ev) on(ev);
      },
    });
    return {
      maxOpenMs: expiresAt - Date.now(),
      mic: (pcm) => line.send({ type: "session.input_audio.append", audio: b64(to24k(pcm)) }),
      say: (_tag, { text }) => line.send({ type: "session.commentary.append", event_id: `e${++events}`, delegation_id: delegation, content: text }),
      cancel: () => undefined,
      forget: () => undefined,
      hints: () => undefined,
      close: () => line.close({ type: "session.close" }),
    };
  },
};
