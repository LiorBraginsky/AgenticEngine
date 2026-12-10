/**
 * Gapless speech playback (PCM16 LE mono @ 24 kHz chunks) for in-app voice. DOM-only.
 *
 * Each chunk becomes an AudioBuffer scheduled back-to-back on the context clock, so chunk
 * boundaries are seamless. flush() stops every scheduled source now (barge-in must cut speech
 * within ~0.3 s). onDrained fires when the last scheduled chunk finished on its own.
 */
import { SPEECH_SAMPLE_RATE } from "@agentic/voice-wire";
import { int16ToFloat } from "./pcm.js";
import type { SpeechPlayerLike } from "./voice-controller.js";

/** Lead time before the first chunk of a burst, so the first buffer is not clipped. */
const START_LEAD_S = 0.03;

export class SpeechPlayer implements SpeechPlayerLike {
  private readonly ctx: AudioContext;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private epoch = 0;

  /** Construct inside a user gesture (mic click / hotkey) so the context is allowed to run. */
  constructor(
    private readonly onDrained: () => void = () => {},
    private readonly sampleRate: number = SPEECH_SAMPLE_RATE,
  ) {
    this.ctx = new AudioContext();
  }

  enqueue(pcm: Int16Array): void {
    if (pcm.length === 0 || this.ctx.state === "closed") return;
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {/* best effort */});
    // createBuffer at the speech rate: Web Audio resamples to the context rate on playback.
    const buffer = this.ctx.createBuffer(1, pcm.length, this.sampleRate);
    buffer.getChannelData(0).set(int16ToFloat(pcm));
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);
    const at = Math.max(this.nextTime, this.ctx.currentTime + START_LEAD_S);
    src.start(at);
    this.nextTime = at + buffer.duration;
    const epoch = this.epoch;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      src.disconnect();
      if (epoch === this.epoch && this.sources.size === 0) this.onDrained();
    };
  }

  pendingMs(): number {
    if (this.ctx.state === "closed") return 0;
    return Math.max(0, (this.nextTime - this.ctx.currentTime) * 1000);
  }

  flush(): void {
    this.epoch += 1; // onended of the sources stopped below must not report a drain
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        /* never started */
      }
      src.disconnect();
    }
    this.sources.clear();
    this.nextTime = 0;
  }

  close(): void {
    this.flush();
    if (this.ctx.state !== "closed") this.ctx.close().catch(() => {/* already closing */});
  }
}
