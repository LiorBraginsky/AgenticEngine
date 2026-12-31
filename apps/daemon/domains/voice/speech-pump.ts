import type { SpokenLang } from "@agentic/voice-wire";
import { speakerFor, voiceOf, type Talk } from "./leading-voice.js";
import type { VoiceSessionDeps } from "./session-deps.js";
import type { CueTimeline } from "./speech-cues.js";
import { sendInFrames, type SpeechJob } from "./speech-job.js";
import { captionText } from "./text.js";
import type { TurnTaker } from "./turn-taker.js";
import type { VoiceWorker } from "./worker-host.js";

export interface SpeechPumpPort {
  deps: VoiceSessionDeps;
  timeline: CueTimeline;
  now: () => number;
  talk: () => Talk;
  langOf: (sentence: string, previous: SpokenLang | undefined) => SpokenLang;
  closed: () => boolean;
  says: (sentence: string) => void;
  sent: () => void;
}

export async function pumpSpeech(job: SpeechJob, taker: TurnTaker, worker: VoiceWorker, port: SpeechPumpPort): Promise<boolean> {
  const { deps, timeline, now } = port;
  let lang: SpokenLang | undefined;
  let traced: SpokenLang | undefined;
  let next = 0;
  let tts: string | undefined;
  try {
    for (;;) {
      while (job.queue.length === 0 && !job.ended && !job.cancelled) {
        await new Promise<void>((r) => (job.wake = r));
        job.wake = undefined;
      }
      if (job.cancelled) break;
      const sentence = job.queue.shift();
      if (sentence === undefined) break;
      const first = lang === undefined;
      const clear = first ? taker.whenClearWhoSpeaks() : undefined;
      if (clear) {
        await clear;
        if (job.cancelled) break;
      }
      lang = port.langOf(sentence, lang);
      if (first) deps.send({ type: "speak_started", turn_id: job.turnId, lang });
      deps.send({ type: "speak_text", turn_id: job.turnId, text: captionText(sentence) });
      port.says(sentence);
      const voice = lang;
      const at = next++;
      let began = false;
      const like = voiceOf(voice, port.talk());
      const speaker = speakerFor(voice, port.talk(), worker);
      tts = speaker.model;
      job.stream = worker.tts(sentence, voice, (pcm) => {
        if (job.cancelled || port.closed()) return;
        if (!began) timeline.starts(job, at, Math.max(now(), taker.playbackEndsAt));
        began = true;
        if (traced !== voice) {
          traced = voice;
          if (tts) {
            const fallback = deps.fallbackFor?.(speaker.lang, tts);
            deps.trace?.record({ kind: "spoke", tts, lang: voice, ...(fallback ? { fallback } : {}) });
          }
        }
        sendInFrames(pcm, (bytes) => deps.sendAudio(bytes));
        taker.addPlayback(pcm.length);
        port.sent();
      }, deps.settings().speed, like);
      await job.stream.done;
      job.stream = undefined;
    }
    return false;
  } catch (err) {
    if (!job.cancelled && !port.closed()) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[voice] tts failed:", message);
      const what = traced === undefined ? "reply not spoken" : "reply cut short";
      deps.trace?.record({ kind: "voice-warning", message: `${what}: speech with ${tts ?? "the voice"} failed (lang ${lang ?? "?"})` });
      deps.send({ type: "voice_error", code: "tts_failed", message });
    }
    return true;
  }
}
