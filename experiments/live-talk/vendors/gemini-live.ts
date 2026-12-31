import type { LiveAdapter, LiveEvent } from "../live.js";
import { openLine } from "./line.js";
import { b64, pcmOf, z } from "./wire.js";

const Frame = z.discriminatedUnion("event_type", [
  z.object({ event_type: z.literal("interaction.created") }),
  z.object({ event_type: z.literal("output.transcript.delta"), source: z.enum(["user", "model"]), text: z.string().max(20_000) }),
  z.object({ event_type: z.literal("function_call"), call_id: z.string(), name: z.string() }),
  z.object({ event_type: z.literal("output.audio.append"), data: z.string() }),
  z.object({ event_type: z.literal("output.completed") }),
  z.object({ event_type: z.literal("output.interrupted") }),
  z.object({ event_type: z.literal("usage_update"), usage: z.object({ audio_in_tokens: z.number(), audio_out_tokens: z.number() }) }),
  z.object({ event_type: z.literal("interaction.requires_reconnection") }),
]);

const USD_IN = 3 / 1_000_000;
const USD_OUT = 12 / 1_000_000;
const TOLD = "For every user turn call ask_engine. Never answer yourself. Say the result aloud.";
const ASK = { type: "function", name: "ask_engine", behavior: "BLOCKING", description: "Answers every request.", parameters: { type: "object", properties: {} } };

export const geminiLive: LiveAdapter = {
  guarantees: { unasked: "after-turn", words: "retold", tie: "order", endMark: true, reportsWords: true, userStart: "words", wordsDuringSpeech: true, turnEnd: "words", hears: "model", cancel: "none" },
  limits: { maxOpenMs: 60 * 60_000, quietCloseMs: 700, leadHoldMs: 0, ownWaitMs: 0, noSoundMs: 8_000, phraseQuietMs: 900, seedTurns: 2, openUsdPerMin: null, usdPerSay: 0, listed: ["uk", "ru", "pl", "en"] },
  model: "gemini-live-1",
  async open({ model, langs, seed }, call, on) {
    let asked: { call_id: string; name: string } | undefined;
    let generation = 1;
    let usd = 0;
    const line = await openLine(call, {
      host: "wss://generativelanguage.googleapis.com",
      path: "/v1beta/interactions/live",
      headers: { "x-goog-api-key": call.key },
      frame: Frame,
      setup: [{
        model, store: false, system_instruction: TOLD, tools: [ASK], generation_config: { thinking_level: "minimal" }, transcription_config: { language_codes: langs },
        ...(seed.length > 0 ? { input: seed.map((s) => ({ role: s.from === "user" ? "user" : "model", text: s.text })), input_mode: "silent" } : {}),
      }],
      ready: (f) => f.event_type === "interaction.created",
      closed: (why) => on({ kind: "closed", why }),
      on: (f) => {
        const ref = `g${generation}`;
        const ev = ((): LiveEvent | undefined => {
          switch (f.event_type) {
            case "output.transcript.delta": return f.source === "user" ? { kind: "user-words", text: f.text, how: "more", final: false } : { kind: "words", ref, text: f.text };
            case "function_call":
              asked = { call_id: f.call_id, name: f.name };
              return { kind: "wants-answer" };
            case "output.audio.append": return { kind: "sound", ref, pcm: pcmOf(f.data) };
            case "output.completed":
            case "output.interrupted":
              generation++;
              return { kind: "done", ref, ok: f.event_type === "output.completed" };
            case "usage_update":
              usd += f.usage.audio_in_tokens * USD_IN + f.usage.audio_out_tokens * USD_OUT;
              return { kind: "meter", usd };
            case "interaction.requires_reconnection": return { kind: "closed", why: "expired" };
            default: return undefined;
          }
        })();
        if (ev) on(ev);
      },
    });
    return {
      mic: (pcm) => line.send({ event_type: "input.audio.append", data: b64(pcm) }),
      say: (_tag, { text }) => {
        line.send(asked ? { event_type: "function_result", ...asked, is_error: false, result: text } : { event_type: "input.text", text: `Say this: ${text}` });
        asked = undefined;
      },
      cancel: () => undefined,
      forget: () => undefined,
      hints: () => undefined,
      close: () => line.close({ event_type: "interaction.complete" }),
    };
  },
};
