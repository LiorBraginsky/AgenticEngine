import { z } from "zod";
import { speechSecretName } from "../../../../secrets/index.js";
import { SpeechError, type SpeechAdapter, type SpeechCall } from "../../../speech.js";
import { askJson, bytesOf, fetchSample, HEAR_TIMEOUT_MS, LIST_TIMEOUT_MS, shortCode, streamPcm } from "../http.js";

const API = "https://api.deepgram.com/v1";
const SAMPLE_HOSTS = ["static.deepgram.com"];
const MAX_TEXT = 2_000;

const Transcript = z.object({
  results: z.object({
    channels: z.array(z.object({
      detected_language: z.string().max(40).nullish().catch(undefined),
      alternatives: z.array(z.object({ transcript: z.string().max(100_000) })),
    })).min(1),
  }),
});
const Voice = z.object({
  name: z.string().max(200).nullish(),
  canonical_name: z.string().min(1).max(200),
  languages: z.array(z.string().max(40)).nullish().catch(undefined),
  metadata: z.object({ accent: z.string().max(200).nullish(), sample: z.string().max(2_000).nullish() }).nullish().catch(undefined),
});
const Models = z.object({ tts: z.array(Voice).max(2_000).nullish() });

const auth = (call: SpeechCall): Record<string, string> => ({ authorization: `Token ${call.key ?? ""}` });

// https://developers.deepgram.com/docs/tts-voice-controls
const SLOWEST: Readonly<Partial<Record<string, number>>> = { en: 0.7, es: 0.9 };

async function allVoices(call: SpeechCall): Promise<z.infer<typeof Voice>[]> {
  return (await askJson(call, `${API}/models`, { headers: auth(call) }, Models, LIST_TIMEOUT_MS)).tts ?? [];
}

// https://developers.deepgram.com/docs/language-detection
// https://developers.deepgram.com/reference/text-to-speech/speak-request
// https://developers.deepgram.com/reference/manage/models/list
export const deepgramSpeech: SpeechAdapter = {
  id: "deepgram",
  label: "Deepgram",
  note: "Does not know every language. It hears 35, without Arabic, Hebrew and some others. Each voice speaks one language; the rest keep Engine's own voices.",
  keyPage: "https://console.deepgram.com",
  secret: () => speechSecretName("deepgram"),
  hearModel: () => "nova-3",
  async hear(pcm, { model }, call) {
    const ask = new URLSearchParams({ model, detect_language: "true", smart_format: "true", encoding: "linear16", sample_rate: "16000", channels: "1" });
    const reply = await askJson(call, `${API}/listen?${ask}`, { method: "POST", headers: { ...auth(call), "content-type": "application/octet-stream" }, body: bytesOf(pcm) }, Transcript, HEAR_TIMEOUT_MS);
    const channel = reply.results.channels[0];
    return { text: channel?.alternatives[0]?.transcript ?? "", lang: shortCode(channel?.detected_language) };
  },
  speakModel: () => "aura-2",
  speaks: (lang, { voice }) => voice.endsWith(`-${lang}`),
  async speak(text, { voice, lang, speed }, onPcm, call) {
    if (text.length > MAX_TEXT) throw new SpeechError("limit");
    const slowest = SLOWEST[lang];
    const ask = new URLSearchParams({ model: voice, encoding: "linear16", container: "none", sample_rate: "24000", ...(speed === 1 || slowest === undefined || !voice.startsWith("aura-2-") ? {} : { speed: String(Math.max(speed, slowest)) }) });
    await streamPcm(call, `${API}/speak?${ask}`, { method: "POST", headers: { ...auth(call), "content-type": "application/json" }, body: JSON.stringify({ text }) }, onPcm);
  },
  async voices(q, _cursor, call) {
    const wanted = q.toLowerCase();
    const voices = (await allVoices(call)).map((v) => {
      const languages = [...new Set((v.languages ?? []).map(shortCode).filter(Boolean))].join(", ");
      const note = [v.metadata?.accent, languages].filter(Boolean).join(", ");
      return { id: v.canonical_name, name: v.name || v.canonical_name, ...(note ? { note } : {}), sample: Boolean(v.metadata?.sample) };
    });
    return { voices: voices.filter((v) => `${v.id} ${v.name} ${v.note ?? ""}`.toLowerCase().includes(wanted)) };
  },
  async sample(voice, call) {
    const url = (await allVoices(call)).find((v) => v.canonical_name === voice)?.metadata?.sample;
    if (!url) throw new SpeechError("unavailable");
    return fetchSample(call, url, SAMPLE_HOSTS);
  },
};
