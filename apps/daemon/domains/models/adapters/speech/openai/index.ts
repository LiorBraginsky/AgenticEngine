import { SpeechError, type HeardSpeech, type SpeechAdapter, type SpeechCall } from "../../../speech.js";
import { transcribe } from "../audio-api.js";

const API = "https://api.openai.com/v1";
const refusedHints = new Set<string>();

// https://developers.openai.com/api/docs/guides/speech-to-text#supported-languages
async function hear(pcm: Int16Array, { model, languages }: { model: string; languages: readonly string[] }, call: SpeechCall): Promise<HeardSpeech> {
  const hints = [model, ...languages].join();
  if (languages.length === 0 || refusedHints.has(hints)) return transcribe(API, pcm, model, call);
  try {
    return await transcribe(API, pcm, model, call, languages);
  } catch (err) {
    if (!(err instanceof SpeechError) || err.status !== 400) throw err;
    const heard = await transcribe(API, pcm, model, call);
    refusedHints.add(hints);
    return heard;
  }
}

// https://developers.openai.com/api/docs/guides/speech-to-text
// Hearing only: its speech models shut down on 2027-01-06 (https://developers.openai.com/api/docs/deprecations)
export const openaiSpeech: SpeechAdapter = {
  id: "openai",
  label: "ChatGPT",
  note: "Needs an API key; a ChatGPT plan does not cover it.",
  keyPage: "https://platform.openai.com/api-keys",
  terms: {
    text: "OpenAI does not keep your recordings. It keeps messages and answers for up to 30 days to check for misuse, or longer if the law or safety requires it. It trains on none of this unless you chose to share data with it.",
    at: "https://developers.openai.com/api/docs/guides/your-data",
    brief: {
      badge: "Recordings not kept",
      line: "Messages kept up to 30 days",
      points: [
        { title: "Your recordings", text: "OpenAI does not keep them." },
        { title: "Messages and answers", text: "Kept for up to 30 days to check for misuse, or longer if the law or safety requires it." },
        { title: "Training", text: "None of this is used, unless you chose to share data with OpenAI." },
      ],
    },
  },
  secret: () => "OPENAI_API_KEY",
  hearModel: () => "gpt-transcribe",
  hear,
};
