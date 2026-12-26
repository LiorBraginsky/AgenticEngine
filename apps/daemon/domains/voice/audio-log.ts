export class AudioLog {
  private chunks: { start: number; pcm: Int16Array }[] = [];
  end = 0;

  append(pcm: Int16Array): void {
    this.chunks.push({ start: this.end, pcm });
    this.end += pcm.length;
  }

  slice(from: number, to: number): Int16Array {
    const a = Math.max(from, this.chunks[0]?.start ?? this.end);
    const b = Math.min(to, this.end);
    const out = new Int16Array(Math.max(0, b - a));
    for (const c of this.chunks) {
      const s = Math.max(a, c.start);
      const e = Math.min(b, c.start + c.pcm.length);
      if (e > s) out.set(c.pcm.subarray(s - c.start, e - c.start), s - a);
    }
    return out;
  }

  trimBefore(sample: number): void {
    while (this.chunks.length > 0) {
      const c = this.chunks[0]!;
      if (c.start + c.pcm.length > sample) break;
      this.chunks.shift();
    }
  }

  clear(): void {
    this.chunks = [];
  }
}

export function joinedAfterGap(before: Int16Array, audio: Int16Array, gap: number, max: number): Int16Array {
  const out = new Int16Array(before.length + gap + audio.length);
  out.set(before, 0);
  out.set(audio, before.length + gap);
  return out.length > max ? out.slice(out.length - max) : out;
}
