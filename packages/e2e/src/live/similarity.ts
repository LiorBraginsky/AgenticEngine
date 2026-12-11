/**
 * How close two sentences are, as 1 − word error rate (0 = nothing in common, 1 = the same words).
 * Used by the live suite to check that speech recognition heard the phrase that was played, and
 * that a reply spoken by a voice is understood again by recognition (a voice nobody can follow,
 * or the wrong language, scores low). Case, punctuation and apostrophe variants are ignored.
 */
export function normalizeWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’ʼ`']/g, "'")
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w.length > 0);
}

/** 1 − WER of `heard` against `said`, clamped to [0, 1]. Empty `said` scores 1 only if `heard` is empty too. */
export function similarity(said: string, heard: string): number {
  const a = normalizeWords(said);
  const b = normalizeWords(heard);
  if (a.length === 0) return b.length === 0 ? 1 : 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return Math.max(0, 1 - prev[b.length]! / a.length);
}
