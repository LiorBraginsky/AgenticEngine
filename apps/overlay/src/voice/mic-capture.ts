import { MIC_SAMPLE_RATE } from "@agentic/voice-wire";
import { MIC_FRAME_MS, createDownsampler, createFramer, floatToInt16 } from "./pcm.js";
import { MicWatch } from "./mic-watch.js";
import type { MicCaptureLike } from "./voice-controller.js";

const WORKLET_SOURCE = `
class MicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.max(128, Math.round(sampleRate * ${MIC_FRAME_MS} / 1000));
    this.buf = new Float32Array(this.size);
    this.fill = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.fill++] = ch[i];
        if (this.fill === this.size) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Float32Array(this.size);
          this.fill = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("agentic-mic-tap", MicTap);
`;

const FRAME_SAMPLES = (MIC_SAMPLE_RATE * MIC_FRAME_MS) / 1000;

export class MicCapture implements MicCaptureLike {
  private stopped = false;
  private stream: MediaStream | undefined;
  private ctx: AudioContext | undefined;
  private node: AudioWorkletNode | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  private watch: MicWatch | undefined;

  async start(onFrame: (frame: Int16Array) => void, onOtherMic: () => void = () => {}): Promise<void> {
    if (this.stopped) return;
    this.watch = new MicWatch(navigator.mediaDevices, onOtherMic);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.stream = stream;
    if (this.stopped) return this.stop();

    const ctx = new AudioContext();
    this.ctx = ctx;
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    if (this.stopped) return this.stop();

    const down = createDownsampler(ctx.sampleRate, MIC_SAMPLE_RATE);
    const framer = createFramer(FRAME_SAMPLES, onFrame);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "agentic-mic-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
    node.port.onmessage = (ev: MessageEvent<unknown>) => {
      if (this.stopped || !(ev.data instanceof Float32Array)) return;
      framer.push(floatToInt16(down(ev.data)));
    };
    source.connect(node);
    node.connect(ctx.destination);
    this.source = source;
    this.node = node;
    if (ctx.state === "suspended") await ctx.resume();
    const track = stream.getAudioTracks()[0];
    if (track !== undefined) this.watch?.opened(track);
  }

  stop(): void {
    this.stopped = true;
    this.watch?.stop();
    this.watch = undefined;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = undefined;
    if (this.node !== undefined) {
      this.node.port.onmessage = null;
      this.node.disconnect();
      this.node = undefined;
    }
    this.source?.disconnect();
    this.source = undefined;
    const ctx = this.ctx;
    this.ctx = undefined;
    if (ctx !== undefined && ctx.state !== "closed") ctx.close().catch(() => {});
  }
}
