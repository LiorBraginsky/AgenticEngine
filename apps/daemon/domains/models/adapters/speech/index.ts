import type { SpeechAdapter } from "../../speech.js";
import { customSpeech } from "./custom/index.js";
import { deepgramSpeech } from "./deepgram/index.js";
import { elevenlabsSpeech } from "./elevenlabs/index.js";
import { googleSpeech } from "./google/index.js";
import { openaiSpeech } from "./openai/index.js";
import { sonioxSpeech } from "./soniox/index.js";
import { xaiSpeech } from "./xai/index.js";

export const SPEECH_ADAPTERS: readonly SpeechAdapter[] = [elevenlabsSpeech, sonioxSpeech, deepgramSpeech, openaiSpeech, xaiSpeech, googleSpeech, customSpeech];
