import { z } from "zod";
import { speechSecretName } from "../../../../secrets/index.js";
import { SpeechError, type SpeechAdapter, type SpeechCall } from "../../../speech.js";
import { askJson, bytesOf, fetchSample, HEAR_TIMEOUT_MS, LIST_TIMEOUT_MS, shortCode, streamPcm } from "../http.js";

const API = "https://api.elevenlabs.io";
const SAMPLE_HOSTS = ["storage.googleapis.com"];
const PAGE = 100;
const VOICE_ID = /^[\w-]+$/;
const SPEAK_MODEL = "eleven_flash_v2_5";
const SPOKEN = new Set("en ja zh de hi fr ko pt it es id nl tr fil pl sv bg ro ar cs el fi hr ms sk da ta uk ru hu no vi".split(" "));

const Transcript = z.object({ text: z.string().max(100_000), language_code: z.string().max(40).nullish().catch(undefined) });
const Voice = z.object({
  voice_id: z.string().min(1).max(200),
  name: z.string().max(200).nullish(),
  labels: z.record(z.string(), z.string().max(200).nullish()).nullish().catch(undefined),
  preview_url: z.string().max(2_000).nullish(),
});
const Voices = z.object({ voices: z.array(Voice).max(1_000), has_more: z.boolean().nullish(), next_page_token: z.string().max(2_000).nullish() });

const auth = (call: SpeechCall): Record<string, string> => ({ "xi-api-key": call.key ?? "" });

function voicePage(params: Record<string, string>, call: SpeechCall): Promise<z.infer<typeof Voices>> {
  return askJson(call, `${API}/v2/voices?${new URLSearchParams({ include_total_count: "false", ...params })}`, { headers: auth(call) }, Voices, LIST_TIMEOUT_MS);
}

// https://elevenlabs.io/docs/overview/models
// https://elevenlabs.io/docs/api-reference/text-to-speech/stream
// https://elevenlabs.io/docs/api-reference/speech-to-text/convert
// https://elevenlabs.io/docs/api-reference/voices/search
export const elevenlabsSpeech: SpeechAdapter = {
  id: "elevenlabs",
  label: "ElevenLabs",
  keyPage: "https://elevenlabs.io/app/settings/api-keys",
  secret: () => speechSecretName("elevenlabs"),
  hearModel: () => "scribe_v3",
  async hear(pcm, { model }, call) {
    const form = new FormData();
    form.append("model_id", model);
    form.append("file_format", "pcm_s16le_16");
    form.append("tag_audio_events", "false");
    form.append("timestamps_granularity", "none");
    form.append("file", new Blob([bytesOf(pcm)]), "speech.pcm");
    const reply = await askJson(call, `${API}/v1/speech-to-text`, { method: "POST", headers: auth(call), body: form }, Transcript, HEAR_TIMEOUT_MS);
    return { text: reply.text, lang: reply.language_code === "cmn" ? "zh" : shortCode(reply.language_code) };
  },
  speakModel: () => SPEAK_MODEL,
  speaks: (lang, { model }) => model !== SPEAK_MODEL || SPOKEN.has(lang),
  async speak(text, { model, voice, lang, speed }, onPcm, call) {
    if (!VOICE_ID.test(voice)) throw new SpeechError("unavailable");
    await streamPcm(call, `${API}/v1/text-to-speech/${voice}/stream?output_format=pcm_24000`, {
      method: "POST",
      headers: { ...auth(call), "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: model, language_code: lang, ...(speed === 1 ? {} : { voice_settings: { speed } }) }),
    }, onPcm);
  },
  async voices(q, cursor, call) {
    const page = await voicePage({ page_size: String(PAGE), ...(q ? { search: q } : {}), ...(cursor ? { next_page_token: cursor } : {}) }, call);
    return {
      voices: page.voices.map((v) => {
        const note = [v.labels?.gender, v.labels?.accent, v.labels?.language].filter(Boolean).join(", ");
        return { id: v.voice_id, name: v.name || v.voice_id, ...(note ? { note } : {}), sample: Boolean(v.preview_url) };
      }),
      ...(page.has_more && page.next_page_token ? { next: page.next_page_token } : {}),
    };
  },
  async sample(voice, call) {
    const page = await voicePage({ voice_ids: voice }, call);
    const url = page.voices.find((v) => v.voice_id === voice)?.preview_url;
    if (!url) throw new SpeechError("unavailable");
    return fetchSample(call, url, SAMPLE_HOSTS);
  },
};
