import { SPEECH_SAMPLE_RATE } from "@agentic/voice-wire";
import { int16ToFloat } from "./pcm.js";
import type { SpeechPlayerLike } from "./voice-controller.js";

const START_LEAD_S = 0.03;

export class SpeechPlayer implements SpeechPlayerLike {
  private readonly ctx: AudioContext;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private epoch = 0;

  constructor(
    private readonly onDrained: () => void = () => {},
    private readonly sampleRate: number = SPEECH_SAMPLE_RATE,
  ) {
    this.ctx = new AudioContext();
  }

  enqueue(pcm: Int16Array): void {
    if (pcm.length === 0 || this.ctx.state === "closed") return;
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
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
    this.epoch += 1;
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
      }
      src.disconnect();
    }
    this.sources.clear();
    this.nextTime = 0;
  }

  close(): void {
    this.flush();
    if (this.ctx.state !== "closed") this.ctx.close().catch(() => {});
  }
}
