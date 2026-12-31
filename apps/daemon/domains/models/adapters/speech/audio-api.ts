import { z } from "zod";
import type { HeardSpeech, OnPcm, SpeechCall } from "../../speech.js";
import { askJson, HEAR_TIMEOUT_MS, streamPcm, wavOf, withSpeed } from "./http.js";

const Transcript = z.object({
  text: z.string().max(100_000),
  language: z.string().max(40).nullish().catch(undefined),
  languages: z.array(z.object({ code: z.string().max(40) })).nullish().catch(undefined),
});

const auth = (call: SpeechCall): Record<string, string> => (call.key === undefined ? {} : { authorization: `Bearer ${call.key}` });

function languageOf({ language, languages }: z.infer<typeof Transcript>): string {
  const said = languages ? (languages.length === 1 ? languages[0]?.code : undefined) : language;
  return said?.toLowerCase().split(/[-_]/)[0] ?? "";
}

export async function transcribe(baseUrl: string, pcm: Int16Array, model: string, call: SpeechCall, languages: readonly string[] = []): Promise<HeardSpeech> {
  const form = new FormData();
  form.append("file", wavOf(pcm), "speech.wav");
  form.append("model", model);
  form.append("response_format", "json");
  for (const lang of languages) form.append("languages[]", lang);
  const reply = await askJson(call, `${baseUrl}/audio/transcriptions`, { method: "POST", headers: auth(call), body: form }, Transcript, HEAR_TIMEOUT_MS);
  return { text: reply.text, lang: languageOf(reply) };
}

export function say(baseUrl: string, text: string, opts: { model: string; voice: string; speed: number }, onPcm: OnPcm, call: SpeechCall): Promise<void> {
  const body = JSON.stringify({ model: opts.model, voice: opts.voice, input: text, response_format: "pcm", ...withSpeed(opts.speed) });
  return streamPcm(call, `${baseUrl}/audio/speech`, { method: "POST", headers: { ...auth(call), "content-type": "application/json" }, body }, onPcm);
}
