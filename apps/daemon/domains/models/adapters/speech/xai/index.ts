import type { DataCondition, ServiceTerms } from "@agentic/contracts";
import { z } from "zod";
import type { SpeechAdapter, SpeechCall } from "../../../speech.js";
import { xaiChat } from "../../chat/xai/index.js";
import { XAI_BASE_URL, XAI_MODELS, XAI_SECRET } from "../../xai.js";
import { askJson, HEAR_TIMEOUT_MS, LIST_TIMEOUT_MS, shortCode, streamPcm, wavOf, withSpeed } from "../http.js";

const SLOWEST = 0.7;
const FASTEST = 1.5;

// https://docs.grok.com/developers/model-capabilities/audio/text-to-speech#supported-languages
const SPOKEN: ReadonlyMap<string, string> = new Map([
  ..."en bn zh fr de hi id it ja ko ru tr vi".split(" ").map((lang) => [lang, lang] as const),
  ["ar", "ar-EG"],
  ["es", "es-ES"],
  ["pt", "pt-BR"],
]);

const Transcript = z.object({ text: z.string().max(100_000), language: z.string().max(40).nullish().catch(undefined) });
const Voices = z.object({ voices: z.array(z.object({ voice_id: z.string().min(1).max(200), name: z.string().max(200).nullish() })).max(1_000) });

const auth = (call: SpeechCall): Record<string, string> => ({ authorization: `Bearer ${call.key ?? ""}` });

function languageOf(tag: string | null | undefined): string {
  const lang = shortCode(tag);
  return lang === "nb" ? "no" : lang;
}

const termsOf = ({ company, keptDays, setting, changeIn, changeAt }: DataCondition): ServiceTerms => ({
  text: `${company} keeps your requests and its replies for ${keptDays} days, unless ${setting} is on in ${changeIn}. It asks you not to send personal data unless that is on.`,
  at: changeAt,
  brief: {
    badge: `Usually kept ${keptDays} days`,
    line: `${company} asks: send no personal data`,
    points: [
      { title: "What is kept", text: `Your requests and its replies, for ${keptDays} days. ${company} asks you to leave personal data out unless ${setting} is on.` },
      { title: `With ${setting} on`, text: `${company} doesn't save what you send. The setting is in ${changeIn}.` },
    ],
  },
});

const row = xaiChat.rows[0];
const kept = row?.dataCondition;

// https://docs.grok.com/developers/model-capabilities/audio/speech-to-text
// https://docs.grok.com/developers/model-capabilities/audio/text-to-speech
// https://docs.grok.com/developers/rest-api-reference/inference/voice
export const xaiSpeech: SpeechAdapter = {
  id: "xai",
  label: "Grok",
  note: `Lists ${SPOKEN.size} languages for its voices, without Ukrainian, Polish and some others. Its voice speaks those too; how well differs.`,
  ...(row?.account ? { keyPage: row.account.keysAt } : {}),
  starter: { id: "eve", name: "Eve" },
  ...(kept ? { terms: termsOf(kept) } : {}),
  refusal: XAI_MODELS.refusal,
  secret: () => XAI_SECRET,
  hearModel: () => "grok-voice-transcribe-2.0",
  async hear(pcm, { model }, call) {
    const form = new FormData();
    form.append("model", model);
    form.append("file", wavOf(pcm), "speech.wav");
    const reply = await askJson(call, `${XAI_BASE_URL}/stt`, { method: "POST", headers: auth(call), body: form }, Transcript, HEAR_TIMEOUT_MS);
    return { text: reply.text, lang: languageOf(reply.language) };
  },
  speakModel: () => "tts",
  lists: (lang) => SPOKEN.has(lang),
  speak: (text, { voice, lang, speed }, onPcm, call) =>
    streamPcm(call, `${XAI_BASE_URL}/tts`, {
      method: "POST",
      headers: { ...auth(call), "content-type": "application/json" },
      body: JSON.stringify({ text, voice_id: voice, language: SPOKEN.get(lang) ?? "auto", output_format: { codec: "pcm", sample_rate: 24_000 }, ...withSpeed(Math.min(FASTEST, Math.max(SLOWEST, speed))) }),
    }, onPcm),
  async voices(q, _cursor, call) {
    const { voices } = await askJson(call, `${XAI_BASE_URL}/tts/voices`, { headers: auth(call) }, Voices, LIST_TIMEOUT_MS);
    const wanted = q.toLowerCase();
    return {
      voices: voices
        .map((v) => ({ id: v.voice_id, name: v.name || v.voice_id, sample: false }))
        .filter((v) => `${v.id} ${v.name}`.toLowerCase().includes(wanted)),
    };
  },
};
