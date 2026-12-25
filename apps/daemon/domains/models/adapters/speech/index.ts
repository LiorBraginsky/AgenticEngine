import type { SpeechAdapter } from "../../speech.js";
import { customSpeech } from "./custom/index.js";
import { openaiSpeech } from "./openai/index.js";

export const SPEECH_ADAPTERS: readonly SpeechAdapter[] = [openaiSpeech, customSpeech];
