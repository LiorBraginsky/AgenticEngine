import { SPEECH_SAMPLE_RATE } from "@agentic/voice-wire";
import { int16ToFloat } from "./pcm.js";
import { PlaybackMeter, type PlaybackCounters } from "./playback-meter.js";
import type { SpeechPlayerLike } from "./voice-controller.js";

const START_LEAD_S = 0.03;
const DUCKED_GAIN = 0.25;
const DUCK_RAMP_S = 0.03;

export class SpeechPlayer implements SpeechPlayerLike {
  private readonly ctx: AudioContext;
  private readonly volume: GainNode;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private epoch = 0;
  private textAt = 0;
  private readonly meter: PlaybackMeter;

  constructor(
    private readonly onDrained: () => void = () => {},
    private readonly sampleRate: number = SPEECH_SAMPLE_RATE,
  ) {
    this.ctx = new AudioContext();
    this.volume = this.ctx.createGain();
    this.volume.connect(this.ctx.destination);
    this.meter = new PlaybackMeter({
      wall: () => performance.now(),
      audio: () => this.ctx.currentTime * 1000,
      repeat: (fn, ms) => {
        const timer = setInterval(fn, ms);
        return () => clearInterval(timer);
      },
    });
  }

  enqueue(pcm: Int16Array): void {
    if (pcm.length === 0 || this.ctx.state === "closed") return;
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    const buffer = this.ctx.createBuffer(1, pcm.length, this.sampleRate);
    buffer.getChannelData(0).set(int16ToFloat(pcm));
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.volume);
    const at = Math.max(this.nextTime, this.ctx.currentTime + START_LEAD_S);
    src.start(at);
    this.meter.queued(buffer.duration * 1000, (at - Math.max(this.nextTime, this.textAt)) * 1000, this.ctx.sampleRate);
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

  takeCounters(): PlaybackCounters | undefined {
    return this.meter.take(this.pendingMs());
  }

  textCame(): void {
    this.textAt = this.ctx.currentTime;
  }

  duck(on: boolean): void {
    this.volume.gain.setTargetAtTime(on ? DUCKED_GAIN : 1, this.ctx.currentTime, DUCK_RAMP_S);
  }

  flush(): void {
    this.meter.drop();
    this.epoch += 1;
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
      }
      src.disconnect();
    }
    this.sources.clear();
    this.volume.gain.setValueAtTime(1, this.ctx.currentTime);
    this.nextTime = 0;
  }

  close(): void {
    this.flush();
    if (this.ctx.state !== "closed") this.ctx.close().catch(() => {});
  }
}
