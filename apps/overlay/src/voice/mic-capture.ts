/**
 * Mic capture for in-app voice (WKWebView). DOM-only; the pure parts live in pcm.ts.
 *
 * getUserMedia (echo cancellation on: barge-in needs it) → AudioWorklet tap → 40 ms Float32
 * batches at the context rate → main thread: linear downsample to 16 kHz, PCM16, exact
 * 640-sample (40 ms) frames.
 *
 * stop() is the privacy path (ADR-0020 "mute stops the mic immediately"): it stops every track
 * (the macOS mic indicator goes off) and closes the AudioContext, synchronously, at any point,
 * including while start() is still awaiting the permission prompt.
 */
import { MIC_SAMPLE_RATE } from "@agentic/voice-wire";
import { MIC_FRAME_MS, createDownsampler, createFramer, floatToInt16 } from "./pcm.js";
import type { MicCaptureLike } from "./voice-controller.js";

// Constant source (never built from input), loaded through a Blob URL so no extra asset or
// bundler config is needed. `sampleRate` is the AudioWorkletGlobalScope global.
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

const FRAME_SAMPLES = (MIC_SAMPLE_RATE * MIC_FRAME_MS) / 1000; // 640

export class MicCapture implements MicCaptureLike {
  private stopped = false;
  private stream: MediaStream | undefined;
  private ctx: AudioContext | undefined;
  private node: AudioWorkletNode | undefined;
  private source: MediaStreamAudioSourceNode | undefined;

  async start(onFrame: (frame: Int16Array) => void): Promise<void> {
    if (this.stopped) return;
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
    // One (silent) output connected to the destination: WebKit only pulls nodes that reach it.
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
  }

  stop(): void {
    this.stopped = true;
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
    if (ctx !== undefined && ctx.state !== "closed") ctx.close().catch(() => {/* already closing */});
  }
}
