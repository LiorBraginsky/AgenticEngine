/**
 * Audio helpers for the live suite: WAV in/out, resampling, and a phrase spoken by macOS `say`
 * (a voice that is not ours, so the Engine's speech recognition is tested on someone else's
 * speech, the way a user's voice is someone else's).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** PCM16 mono → a WAV file's bytes. */
export function wavBytes(pcm: Int16Array, rate: number): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** A PCM16 mono WAV → samples and rate (the first `data` chunk; other chunks skipped). */
export function readWav(bytes: Buffer): { pcm: Int16Array; rate: number } {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") throw new Error("not a WAV file");
  let off = 12;
  let rate = 0;
  let channels = 1;
  while (off + 8 <= bytes.length) {
    const id = bytes.toString("ascii", off, off + 4);
    const size = bytes.readUInt32LE(off + 4);
    if (id === "fmt ") {
      channels = bytes.readUInt16LE(off + 10);
      rate = bytes.readUInt32LE(off + 12);
      if (bytes.readUInt16LE(off + 22) !== 16) throw new Error("WAV is not 16-bit");
    } else if (id === "data") {
      const n = Math.floor(Math.min(size, bytes.length - off - 8) / 2 / channels);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = bytes.readInt16LE(off + 8 + i * 2 * channels);
      return { pcm, rate };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error("WAV has no data chunk");
}

/** Linear resampling (good enough for speech recognition checks). */
export function resample(pcm: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return pcm;
  const n = Math.floor((pcm.length * to) / from);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, pcm.length - 1);
    const f = x - i0;
    out[i] = Math.round((pcm[i0] ?? 0) * (1 - f) + (pcm[i1] ?? 0) * f);
  }
  return out;
}

/** The macOS voices installed for a locale prefix (e.g. "uk_"), from `say -v ?`. */
export function sayVoices(localePrefix: string): string[] {
  const r = Bun.spawnSync(["/usr/bin/say", "-v", "?"], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) return [];
  return new TextDecoder().decode(r.stdout).split("\n")
    .map((l) => /^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})\b/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null && m[2]!.startsWith(localePrefix))
    .map((m) => m[1]!.trim());
}

/** `text` spoken by macOS `say` with `voice`, as PCM16 mono 16 kHz (what the mic path sends). */
export function sayPcm(text: string, voice: string): Int16Array {
  const dir = mkdtempSync(join(tmpdir(), "live-say-"));
  try {
    const out = join(dir, "phrase.wav");
    // Argument array, never a shell string (CLAUDE.md). LEI16@16000 = PCM16 LE at 16 kHz.
    const r = Bun.spawnSync(["/usr/bin/say", "-v", voice, "-o", out, "--file-format=WAVE", "--data-format=LEI16@16000", text], { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`say failed: ${new TextDecoder().decode(r.stderr)}`);
    const { pcm, rate } = readWav(readFileSync(out));
    return resample(pcm, rate, 16_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Seconds of digital silence at 16 kHz, appended so the turn detector sees the end. */
export function withSilence(pcm: Int16Array, seconds: number, rate = 16_000): Int16Array {
  const out = new Int16Array(pcm.length + Math.round(seconds * rate));
  out.set(pcm);
  return out;
}

export function saveWav(path: string, pcm: Int16Array, rate: number): void {
  writeFileSync(path, wavBytes(pcm, rate));
}
