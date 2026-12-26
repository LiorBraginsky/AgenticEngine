import { MIC_SAMPLE_RATE } from "@agentic/voice-wire";
import type { VoicePrint } from "./known-voice.js";

const TELLS_SAMPLES = MIC_SAMPLE_RATE;

export interface PhraseVoice {
  readonly prints: readonly VoicePrint[] | undefined;
  readonly heard: Promise<readonly VoicePrint[]>;
}

export function voiceOfPiece(pcm: Int16Array, voices: ((pcm: Int16Array) => Promise<VoicePrint[]>) | undefined): PhraseVoice {
  if (!voices || pcm.length < TELLS_SAMPLES) return { prints: [], heard: Promise.resolve([]) };
  const heard = voices(pcm).catch((): VoicePrint[] => []);
  const piece: { prints: VoicePrint[] | undefined; heard: Promise<VoicePrint[]> } = { prints: undefined, heard };
  heard.then((prints) => (piece.prints = prints), () => undefined);
  return piece;
}

export function voiceOfPhrase(pieces: readonly PhraseVoice[]): PhraseVoice {
  return {
    get prints() {
      const all = pieces.map((p) => p.prints);
      return all.every((p) => p !== undefined) ? all.flat() : undefined;
    },
    heard: Promise.all(pieces.map((p) => p.heard)).then((all) => all.flat()),
  };
}
