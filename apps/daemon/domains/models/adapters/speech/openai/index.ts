import type { SpeechAdapter } from "../../../speech.js";
import { transcribe } from "../audio-api.js";

// https://developers.openai.com/api/docs/guides/speech-to-text
// Hearing only: its speech models shut down on 2027-01-06 (https://developers.openai.com/api/docs/deprecations)
export const openaiSpeech: SpeechAdapter = {
  id: "openai",
  label: "OpenAI",
  note: "Needs an API key; a ChatGPT plan does not cover it.",
  keyPage: "https://platform.openai.com/api-keys",
  terms: { text: "OpenAI does not keep your recordings. It does not train on them unless you chose to share data with it.", at: "https://developers.openai.com/api/docs/guides/your-data" },
  secret: () => "OPENAI_API_KEY",
  hearModel: () => "gpt-transcribe",
  hear: (pcm, { model }, call) => transcribe("https://api.openai.com/v1", pcm, model, call),
};
