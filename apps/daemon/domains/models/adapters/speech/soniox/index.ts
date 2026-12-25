import { z } from "zod";
import { speechSecretName } from "../../../../secrets/index.js";
import type { SpeechAdapter, SpeechCall } from "../../../speech.js";
import { askJson, LIST_TIMEOUT_MS, streamPcm, withSpeed } from "../http.js";
import { hearLive } from "./hear-live.js";

const SPEAK_MODEL = "tts-rt-v2";

const Voices = z.object({
  voices: z.array(z.object({
    id: z.string().min(1).max(200),
    gender: z.string().max(40).nullish(),
    accent: z.string().max(80).nullish(),
    description: z.string().max(2_000).nullish(),
  })).max(1_000),
  next_page_cursor: z.string().max(2_000).nullish(),
});

const auth = (call: SpeechCall): Record<string, string> => ({ authorization: `Bearer ${call.key ?? ""}` });

// https://docs.soniox.com/api-reference/stt/websocket-api
// https://docs.soniox.com/api-reference/tts/generate_tts
// https://docs.soniox.com/api-reference/tts/get_shared_voices
export const sonioxSpeech: SpeechAdapter = {
  id: "soniox",
  label: "Soniox",
  keyPage: "https://console.soniox.com",
  secret: () => speechSecretName("soniox"),
  hearModel: () => "stt-rt-v6",
  hear: (pcm, { model }, call) => hearLive(pcm, model, auth(call), call),
  speakModel: () => SPEAK_MODEL,
  speak: (text, { model, voice, lang, speed }, onPcm, call) =>
    streamPcm(call, "https://tts-rt.soniox.com/tts", {
      method: "POST",
      headers: { ...auth(call), "content-type": "application/json" },
      body: JSON.stringify({ model, language: lang, voice, audio_format: "pcm_s16le", sample_rate: 24_000, text, ...withSpeed(speed) }),
    }, onPcm),
  async voices(q, cursor, call) {
    const ask = new URLSearchParams({ model: SPEAK_MODEL, limit: "200", ...(cursor ? { cursor } : {}) });
    const page = await askJson(call, `https://api.soniox.com/v1/shared-voices?${ask}`, { headers: auth(call) }, Voices, LIST_TIMEOUT_MS);
    const wanted = q.toLowerCase();
    return {
      voices: page.voices
        .filter((v) => `${v.id} ${v.gender ?? ""} ${v.accent ?? ""} ${v.description ?? ""}`.toLowerCase().includes(wanted))
        .map((v) => {
          const note = [v.gender, v.accent].filter(Boolean).join(", ");
          return { id: v.id, name: v.id, ...(note ? { note } : {}), sample: false };
        }),
      ...(page.next_page_cursor ? { next: page.next_page_cursor } : {}),
    };
  },
};
