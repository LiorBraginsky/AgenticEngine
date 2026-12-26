import type { Verdict } from "./said-to-engine.js";

export type VoicePrint = Float32Array;
export type Whose = "own" | "other" | "unsure";

const SAME_VOICE = 0.3;
const STRANGERS_TO_FORGET = 2;

type Sample =
  | { at: "empty" }
  | { at: "heard"; prints: readonly VoicePrint[] }
  | { at: "ready"; voice: VoicePrint; strangers: number };

function likeness(a: VoicePrint, b: VoicePrint): number {
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return ab / Math.sqrt(aa * bb);
}

const same = (a: VoicePrint, b: VoicePrint): boolean => likeness(a, b) >= SAME_VOICE;

const middle = (prints: readonly VoicePrint[]): VoicePrint =>
  Float32Array.from(prints[0] ?? [], (_, i) => prints.reduce((sum, p) => sum + (p[i] ?? 0), 0) / prints.length);

const oneVoice = (prints: readonly VoicePrint[]): boolean =>
  prints.length > 0 && prints.every((a, i) => prints.slice(i + 1).every((b) => same(a, b)));

export class KnownVoice {
  #sample: Sample = { at: "empty" };

  get state(): Sample["at"] {
    return this.#sample.at;
  }

  whose(prints: readonly VoicePrint[]): Whose {
    const sample = this.#sample;
    if (sample.at !== "ready" || prints.length === 0) return "unsure";
    return prints.some((p) => same(p, sample.voice)) ? "own" : "other";
  }

  canTeach(prints: readonly VoicePrint[]): boolean {
    return this.#sample.at !== "ready" && oneVoice(prints);
  }

  judged(prints: readonly VoicePrint[], verdict?: Verdict): void {
    if (this.#sample.at === "ready") this.#sample = this.afterReady(this.#sample, prints, verdict);
    else if (verdict === "engine" && oneVoice(prints)) this.#sample = this.taught(this.#sample, prints);
  }

  forget(): void {
    this.#sample = { at: "empty" };
  }

  private taught(sample: Exclude<Sample, { at: "ready" }>, prints: readonly VoicePrint[]): Sample {
    if (sample.at === "heard" && same(middle(sample.prints), middle(prints))) {
      return { at: "ready", voice: middle([...sample.prints, ...prints]), strangers: 0 };
    }
    return { at: "heard", prints };
  }

  private afterReady(sample: Extract<Sample, { at: "ready" }>, prints: readonly VoicePrint[], verdict: Verdict | undefined): Sample {
    const whose = this.whose(prints);
    if (whose === "own" || (whose === "other" && verdict === "others")) return { ...sample, strangers: 0 };
    if (whose !== "other" || verdict !== "engine") return sample;
    const strangers = sample.strangers + 1;
    return strangers >= STRANGERS_TO_FORGET ? { at: "empty" } : { ...sample, strangers };
  }
}
