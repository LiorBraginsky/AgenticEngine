import { z } from "zod";
import { SpeechError, type SpeechAdapter, type SpeechCall } from "../../../speech.js";
import { GOOGLE_MODELS } from "../../google.js";
import { askJson, bytesOf, faultOfRefusal, HEAR_TIMEOUT_MS, shortCode, streamEvents, type SpeechRequest } from "../http.js";
import { VOICES } from "./voices.js";

const API = "https://generativelanguage.googleapis.com/v1beta/interactions";

// https://ai.google.dev/gemini-api/docs/transcribe#supported-languages
const HEARD: ReadonlyMap<string, string> = new Map(
  "uk-UA en-US ru-RU ar-EG bg-BG bn-BD ca-ES cs-CZ da-DK de-DE el-GR es-419 fi-FI fr-FR he-IL hi-IN hr-HR hu-HU id-ID it-IT ja-JP kk-KZ kn-IN ko-KR lt-LT ms-MY nl-NL pl-PL pt-BR ro-RO sk-SK sl-SI sv-SE te-IN th-TH tr-TR vi-VN"
    .split(" ").map((code): [string, string] => [code.slice(0, 2), code]).concat([["no", "nb-NO"], ["zh", "cmn-Hans-CN"]]),
);

// https://ai.google.dev/gemini-api/docs/speech-generation#languages
const SPOKEN = new Set("en ru ar bg bn ca cs da de el es fr he hi hr hu id it ja kk kn ko ms nl no pl pt ro sk ta te tr vi zh".split(" "));

const Heard = z.object({
  status: z.string(),
  steps: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({
      type: z.string(),
      text: z.string().max(100_000).nullish(),
      annotations: z.array(z.object({ type: z.string(), language_code: z.string().nullish() })).nullish(),
    })).nullish(),
  })).nullish(),
});

const SpokenEvent = z.object({
  event_type: z.string(),
  delta: z.object({ type: z.string(), data: z.string().base64().nullish(), mime_type: z.string().nullish(), sample_rate: z.number().nullish() }).nullish(),
  error: z.object({ code: z.string().nullish(), message: z.string().nullish() }).nullish(),
  interaction: z.object({ status: z.string().nullish() }).nullish(),
});
type SpokenEvent = z.infer<typeof SpokenEvent>;

// https://ai.google.dev/gemini-api/docs/api-errors
const STATUS_OF: ReadonlyMap<string, number> = new Map([
  ["authentication", 401],
  ["payment_required", 402],
  ["permission_denied", 403],
  ["rate_limit_exceeded", 429],
  ["quota_exceeded", 429],
  ["too_many_requests", 429],
]);

const ask = (call: SpeechCall, body: Record<string, unknown>): SpeechRequest => ({
  method: "POST",
  headers: { "x-goog-api-key": call.key ?? "", "content-type": "application/json" },
  body: JSON.stringify({ store: false, ...body }),
});

function hints(languages: readonly string[]): { generation_config?: unknown } {
  const codes = languages.flatMap((lang) => HEARD.get(lang) ?? []);
  return codes.length > 0 && codes.length === languages.length ? { generation_config: { transcription_config: { language_codes: codes } } } : {};
}

const OUR_CODE: ReadonlyMap<string, string> = new Map([["cmn", "zh"], ["nb", "no"]]);

function onlyLanguage(tags: readonly (string | null | undefined)[]): string {
  const [first = "", ...others] = new Set(tags.map(shortCode));
  return others.length > 0 ? "" : OUR_CODE.get(first) ?? first;
}

function soundOf({ data, mime_type, sample_rate }: NonNullable<SpokenEvent["delta"]>): Uint8Array {
  if ((mime_type ?? "audio/l16").split(";")[0] !== "audio/l16" || (sample_rate ?? 24_000) !== 24_000) throw new SpeechError("failed");
  return Buffer.from(data ?? "", "base64");
}

// https://ai.google.dev/api/interactions-api
export const googleSpeech: SpeechAdapter = {
  id: "google",
  label: "Gemini",
  note: "It does not list Ukrainian, Finnish, Lithuanian, Slovenian, Swedish or Thai for its voices. Its voice speaks those too; how well differs.",
  keyPage: "https://aistudio.google.com/api-keys",
  starter: { id: "Kore", name: "Kore" },
  terms: {
    text: "On the free tier Google uses what you send and what it answers to improve its products, and people may read both, so say nothing personal there. With billing on, or in the EEA, Switzerland or the UK, it does not, but keeps them for a limited time to check for misuse. Engine can't see which tier your key has.",
    at: "https://ai.google.dev/gemini-api/terms",
    brief: {
      badge: "Free plan isn't private",
      line: "There, people may read your data",
      points: [
        { title: "On a free plan", text: "Google uses what you send and what it answers to improve its products. People may read both, so say nothing personal." },
        { title: "Billing on, or in the EEA, Switzerland or the UK", text: "Not used to improve products. Kept for a limited time to check for misuse." },
        { title: "Which one is yours", text: "Engine can't see it. Look in Google AI Studio." },
      ],
    },
  },
  refusal: GOOGLE_MODELS.refusal,
  secret: () => "GOOGLE_API_KEY",
  hearModel: () => "gemini-transcribe-1",
  async hear(pcm, { model, languages }, call) {
    const audio = { type: "audio", data: Buffer.from(bytesOf(pcm)).toString("base64"), mime_type: "audio/l16;rate=16000" };
    const { status, steps } = await askJson(call, API, ask(call, { model, input: [audio], ...hints(languages) }), Heard, HEAR_TIMEOUT_MS);
    if (status !== "completed") throw new SpeechError("failed");
    const said = (steps ?? []).filter((s) => s.type === "model_output").flatMap((s) => s.content ?? []);
    const words = said.flatMap((c) => c.annotations ?? []).filter((a) => a.type === "word_info");
    return { text: said.map((c) => (c.type === "text" ? c.text ?? "" : "")).join(""), lang: onlyLanguage(words.map((w) => w.language_code)) };
  },
  speakModel: () => "gemini-3.8-flash-lite-tts",
  lists: (lang) => SPOKEN.has(lang),
  speak(text, { model, voice, speed }, onPcm, call) {
    const style = speed === 1 ? {} : { annotations: [{ type: "speech_metadata", style: speed < 1 ? "speaking slowly" : "speaking rapidly" }] };
    const body = {
      model,
      stream: true,
      input: [{ type: "user_input", content: [{ type: "text", text, ...style }] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice }] },
    };
    return streamEvents(call, API, ask(call, body), SpokenEvent, ({ event_type, delta, error, interaction }, sound) => {
      if (event_type === "error") throw new SpeechError(faultOfRefusal(call, STATUS_OF.get(error?.code ?? "") ?? 500, JSON.stringify({ error })));
      if (event_type === "step.delta" && delta?.type === "audio") sound(soundOf(delta));
      if (event_type !== "interaction.completed") return false;
      if (interaction?.status !== "completed") throw new SpeechError("failed");
      return true;
    }, onPcm);
  },
  voices(q) {
    const wanted = q.toLowerCase();
    const voices = Object.entries(VOICES).map(([name, note]) => ({ id: name, name, note, sample: false }));
    return Promise.resolve({ voices: voices.filter((v) => `${v.name} ${v.note}`.toLowerCase().includes(wanted)) });
  },
};
