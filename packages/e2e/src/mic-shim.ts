/**
 * A stand-in microphone for e2e and live runs (never shipped).
 *
 * The overlay's MicCapture calls navigator.mediaDevices.getUserMedia({ audio }). This init script
 * answers that call with the stream of a MediaStreamAudioDestinationNode, so everything after it
 * is the overlay's real code: its AudioWorklet tap, the 16 kHz downsampler, the 40 ms framer, the
 * /voice socket. Only the physical device is replaced. A test then "speaks" with
 * `__e2eMic.play(base64Pcm16, sampleRate)`, which plays the clip into that stream in real time.
 *
 * Between clips the stream carries digital silence, like a quiet room. Written as a string: it
 * runs in the page, not in Bun, and must not be bundled.
 */
export function micShim(): string {
  return `(() => {
  let ctx = null;
  let dest = null;
  const mic = {
    opened: 0,
    playing: false,
    tracks: [],
    /** Tracks the overlay still holds open (0 = the mic is released, the macOS indicator is off). */
    live() { return mic.tracks.filter((t) => t.readyState === "live").length; },
    async play(b64, rate) {
      if (!ctx) throw new Error("the overlay has not opened the mic yet");
      if (ctx.state !== "running") await ctx.resume();
      const bin = atob(b64);
      const n = bin.length >> 1;
      const buf = ctx.createBuffer(1, n, rate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < n; i++) {
        let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
        if (v >= 0x8000) v -= 0x10000;
        ch[i] = v / 32768;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(dest);
      mic.playing = true;
      await new Promise((resolve) => { src.onended = resolve; src.start(); });
      mic.playing = false;
    },
  };
  window.__e2eMic = mic;
  const md = navigator.mediaDevices || {};
  const original = md.getUserMedia ? md.getUserMedia.bind(md) : null;
  md.getUserMedia = async (constraints) => {
    if (!constraints || !constraints.audio) {
      if (original) return original(constraints);
      throw new DOMException("no camera in e2e", "NotFoundError");
    }
    if (!ctx) {
      ctx = new AudioContext({ sampleRate: 48000 });
      dest = ctx.createMediaStreamDestination();
      dest.channelCount = 1;
    }
    if (ctx.state !== "running") await ctx.resume();
    mic.opened += 1;
    const stream = dest.stream.clone();
    mic.tracks.push(...stream.getTracks());
    return stream;
  };
  if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { value: md });
})();`;
}

/** PCM16 LE mono bytes → base64, for `__e2eMic.play`. */
export function pcmToBase64(pcm: Int16Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
}

/** A tone burst: loud enough for the fake worker's energy VAD (mean |s| > 1000), then silence. */
export function toneBurst(sampleRate: number, toneMs: number, silenceMs: number, amp = 9000, hz = 220): Int16Array {
  const tone = Math.round((sampleRate * toneMs) / 1000);
  const out = new Int16Array(tone + Math.round((sampleRate * silenceMs) / 1000));
  for (let i = 0; i < tone; i++) out[i] = Math.round(amp * Math.sin((2 * Math.PI * hz * i) / sampleRate));
  return out;
}
