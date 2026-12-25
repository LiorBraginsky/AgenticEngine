import { createHash } from "node:crypto";
import { speechSecretName } from "../../../../secrets/index.js";
import { parseBaseUrl } from "../../../config.js";
import { SpeechError, type CustomSpeech, type SpeechAdapter } from "../../../speech.js";
import { say, transcribe } from "../audio-api.js";

function address(custom: CustomSpeech | undefined): { url: string; loopback: boolean } {
  const parsed = parseBaseUrl(custom?.baseUrl ?? "");
  if (!parsed.ok) throw new SpeechError("unavailable");
  return parsed.value;
}

export const customSpeech: SpeechAdapter = {
  id: "custom",
  label: "Custom provider",
  note: "Any server with the common /audio/transcriptions and /audio/speech API.",
  custom: true,
  keyOptional: true,
  secret(custom) {
    if (custom === undefined) return null;
    const { url, loopback } = address(custom);
    return loopback ? null : speechSecretName(`custom-${createHash("sha256").update(new URL(url).origin).digest("hex").slice(0, 16)}`);
  },
  hearModel: (custom) => custom?.hearModel ?? "whisper-1",
  hear: (pcm, { model }, call) => transcribe(address(call.custom).url, pcm, model, call),
  speakModel: (custom) => custom?.speakModel ?? "tts-1",
  speak: (text, opts, onPcm, call) => say(address(call.custom).url, text, opts, onPcm, call),
};
