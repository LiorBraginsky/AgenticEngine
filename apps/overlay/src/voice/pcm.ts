export function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

export function int16ToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = (input[i] ?? 0) / 0x8000;
  return out;
}

export function encodePcm16LE(samples: Int16Array): ArrayBuffer {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i] ?? 0, true);
  return buf;
}

export function decodePcm16LE(buf: ArrayBuffer): Int16Array {
  const n = Math.floor(buf.byteLength / 2);
  const view = new DataView(buf);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

export function createDownsampler(inRate: number, outRate: number): (input: Float32Array) => Float32Array {
  if (!(inRate > 0) || !(outRate > 0)) throw new RangeError("sample rates must be positive");
  if (outRate > inRate) throw new RangeError("createDownsampler only downsamples");
  if (inRate === outRate) return (input) => input.slice();
  const step = inRate / outRate;
  let pos = 0;
  let prev = 0;
  return (input) => {
    const n = input.length;
    const out: number[] = [];
    while (pos < n - 1) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const a = i < 0 ? prev : (input[i] ?? 0);
      const b = input[i + 1] ?? 0;
      out.push(a + (b - a) * frac);
      pos += step;
    }
    if (n > 0) {
      pos -= n;
      prev = input[n - 1] ?? 0;
    }
    return Float32Array.from(out);
  };
}

export function createFramer(frameSamples: number, onFrame: (frame: Int16Array) => void): {
  push(samples: Int16Array): void;
  reset(): void;
} {
  if (!Number.isInteger(frameSamples) || frameSamples <= 0) throw new RangeError("frameSamples must be a positive integer");
  let buf = new Int16Array(frameSamples);
  let fill = 0;
  return {
    push(samples) {
      let off = 0;
      while (off < samples.length) {
        const take = Math.min(frameSamples - fill, samples.length - off);
        buf.set(samples.subarray(off, off + take), fill);
        fill += take;
        off += take;
        if (fill === frameSamples) {
          onFrame(buf);
          buf = new Int16Array(frameSamples);
          fill = 0;
        }
      }
    },
    reset() {
      fill = 0;
    },
  };
}

export const MIC_FRAME_MS = 40;
