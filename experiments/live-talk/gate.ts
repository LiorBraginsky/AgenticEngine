import { msOf, type Dropped, type GateLevel, type LiveEvent, type LiveGuarantees, type LiveLimits, type SaidHow, type SayClass, type WordCheck } from "./live.js";

export interface GateRules {
  laterRefMayWin: boolean;
  holdBy: "sound" | "clock";
  soundWaitsForWords: boolean;
  cancelWhileSaying: boolean;
}
export const AS_WRITTEN: GateRules = { laterRefMayWin: false, holdBy: "sound", soundWaitsForWords: false, cancelWhileSaying: true };
export const CHANGED: GateRules = { laterRefMayWin: true, holdBy: "clock", soundWaitsForWords: true, cancelWhileSaying: false };

export type GateOut = { pass: Int16Array } | { drop: Dropped; ms: number; ref: string } | { cancel: string } | { end: SaidHow };

const keyOf = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export const sameWords = (ours: string, theirs: string): boolean => keyOf(ours) === keyOf(theirs);
export const startsLike = (ours: string, theirsSoFar: string): boolean => keyOf(ours).startsWith(keyOf(theirsSoFar));
const FIRST_WORDS = 8;
const enough = (ours: string, theirs: string): boolean => keyOf(theirs).length >= Math.min(FIRST_WORDS, keyOf(ours).length);
export const longestMs = (text: string): number => 1_000 + text.length * 100;

export function gateLevel(g: LiveGuarantees): GateLevel | "refused" {
  if (g.tie === "id") return "bound";
  if (g.tie === "order" && g.reportsWords && g.words !== "retold") return "ordered";
  return g.tie === "none" && !g.endMark && !g.reportsWords ? "refused" : "window";
}

export function wordCheck(g: LiveGuarantees, must: SayClass): WordCheck {
  if (g.words === "retold") return must === "binding" ? "refuse" : "after";
  return g.words === "read" && must !== "plain" ? "whole" : "prefix";
}

interface Sound {
  held: Int16Array[];
  heldMs: number;
  report: string;
  since: number;
}
interface Say extends Sound {
  tag: string;
  text: string;
  check: WordCheck;
  ref: string | undefined;
  passedMs: number;
  lastSoundAt: number | undefined;
  firstSoundAt: number | undefined;
}

const READ_MS_PER_CHAR = 60;
const nothing = (since: number): Sound => ({ held: [], heldMs: 0, report: "", since });

export class LiveGate {
  readonly level: GateLevel;
  private say: Say | undefined;
  private readonly candidates = new Map<string, Sound>();
  private readonly strays = new Map<string, number>();
  private readonly told = new Set<string>();
  private refused = 0;
  private strayAt = -Infinity;
  private ownDueUntil = -Infinity;

  constructor(
    private readonly g: LiveGuarantees,
    private readonly l: LiveLimits,
    private readonly now: () => number,
    private readonly rules: GateRules = CHANGED,
  ) {
    const level = gateLevel(g);
    if (level === "refused") throw new Error("a line with no tie, no end mark and no report cannot be gated");
    this.level = level;
  }

  get saying(): boolean {
    return this.say !== undefined;
  }

  askAt(): number {
    if (this.say) return Infinity;
    if (this.level === "bound") return this.now();
    if (this.level === "window") return Math.max(this.strayAt + this.l.quietCloseMs, this.ownDueUntil);
    return Math.max(this.ownDueUntil, ...[...this.strays.values()].map((at) => at + this.l.ownWaitMs));
  }

  mayAsk(): boolean {
    return this.askAt() <= this.now();
  }

  asked(tag: string, text: string, check: WordCheck): void {
    this.refused = 0;
    this.say = { ...nothing(this.now()), tag, text, check, ref: undefined, passedMs: 0, lastSoundAt: undefined, firstSoundAt: undefined };
  }

  userEnded(): void {
    if (this.level !== "bound" && this.g.unasked !== "never" && this.strays.size === 0) this.ownDueUntil = this.now() + this.l.ownWaitMs;
  }

  on(ev: LiveEvent): GateOut[] {
    if (ev.kind !== "sound" && ev.kind !== "words" && ev.kind !== "done") return [];
    if (this.level === "window") return this.inWindow(ev);
    if (this.level === "bound") return ev.tag !== undefined && ev.tag === this.say?.tag ? this.ours(ev, this.say) : this.stray(ev, ev.tag === undefined ? "unasked" : "late");
    const say = this.say;
    if (say && ev.ref === say.ref) return this.ours(ev, say);
    if (say && !say.ref && !this.strays.has(ev.ref) && !this.told.has(ev.ref) && (this.rules.laterRefMayWin || this.refused === 0)) return this.candidate(ev, say);
    return this.stray(ev, "unasked");
  }

  tick(): GateOut[] {
    const say = this.say;
    if (!say) return [];
    const now = this.now();
    const out: GateOut[] = [];
    if (this.rules.holdBy === "clock") for (const [ref, c] of [...this.candidates]) if (c.heldMs > 0 && c.report === "" && now - c.since >= this.l.leadHoldMs) out.push(...this.reject(ref, "too-long"));
    if (now < this.dueAt(say)) return out;
    if (this.level === "window" && say.lastSoundAt !== undefined) return [...out, ...this.finish(say, this.how(say))];
    return [...out, ...this.cancelOf(say), ...this.dropHeld(say, "too-long", say.ref ?? ""), ...this.finish(say, say.passedMs > 0 ? "differently" : "not-said")];
  }

  nextAt(): number | undefined {
    const say = this.say;
    if (!say) return undefined;
    const holds = this.rules.holdBy === "clock" ? [...this.candidates.values()].filter((c) => c.heldMs > 0 && c.report === "").map((c) => c.since + this.l.leadHoldMs) : [];
    return Math.min(this.dueAt(say), ...holds);
  }

  cut(): GateOut[] {
    const say = this.say;
    if (!say) return [];
    const out = this.cancelOf(say);
    for (const ref of this.candidates.keys()) this.strays.set(ref, this.now());
    if (say.ref) this.strays.set(say.ref, this.now());
    else this.ownDueUntil = this.now() + this.l.ownWaitMs;
    this.strayAt = this.now();
    return [...out, ...this.dropHeld(say, "late", say.ref ?? ""), ...this.finish(say, say.passedMs > 0 ? "differently" : "not-said")];
  }

  private dueAt(say: Say): number {
    if (say.lastSoundAt === undefined) return say.since + this.l.noSoundMs;
    if (this.level === "window") return Math.min(say.lastSoundAt + this.l.quietCloseMs, (say.firstSoundAt ?? say.since) + longestMs(say.text));
    return say.lastSoundAt + this.l.noSoundMs;
  }

  private inWindow(ev: Extract<LiveEvent, { kind: "sound" | "words" | "done" }>): GateOut[] {
    const say = this.say;
    if (!say) {
      if (ev.kind === "sound") {
        this.strayAt = this.now();
        this.ownDueUntil = -Infinity;
      }
      return ev.kind === "sound" ? [{ drop: "outside", ms: msOf(ev.pcm), ref: ev.ref }] : [];
    }
    if (ev.kind === "words") say.report += ev.text;
    if (ev.kind === "done") return this.g.endMark && say.lastSoundAt !== undefined ? this.finish(say, this.how(say)) : [];
    if (ev.kind !== "sound") return [];
    this.sounded(say);
    say.passedMs += msOf(ev.pcm);
    if (say.passedMs <= longestMs(say.text)) return [{ pass: ev.pcm }];
    this.strayAt = this.now();
    return [{ drop: "too-long", ms: msOf(ev.pcm), ref: ev.ref }, ...this.finish(say, "differently")];
  }

  private ours(ev: Extract<LiveEvent, { kind: "sound" | "words" | "done" }>, say: Say): GateOut[] {
    if (ev.kind === "words") {
      say.ref ??= ev.ref;
      say.report += ev.text;
      return startsLike(say.text, say.report) ? (say.check === "prefix" ? this.release(say, this.covered(say)) : []) : this.differs(say, ev.ref);
    }
    if (ev.kind === "done") {
      const how = this.how(say);
      if (how === "as-written" || (say.check === "prefix" && how === "unchecked")) return [...this.release(say), ...this.finish(say, how)];
      return [...this.dropHeld(say, "differs", ev.ref), ...this.finish(say, say.passedMs > 0 ? "differently" : "not-said")];
    }
    say.ref ??= ev.ref;
    this.sounded(say);
    if (say.passedMs + say.heldMs + msOf(ev.pcm) > longestMs(say.text)) {
      return [...this.cancelOf(say), ...this.dropHeld(say, "too-long", ev.ref), { drop: "too-long", ms: msOf(ev.pcm), ref: ev.ref }, ...this.lost(say, ev.ref)];
    }
    say.held.push(ev.pcm);
    say.heldMs += msOf(ev.pcm);
    return say.check === "whole" ? [] : this.release(say, this.covered(say));
  }

  private candidate(ev: Extract<LiveEvent, { kind: "sound" | "words" | "done" }>, say: Say): GateOut[] {
    const c = this.candidates.get(ev.ref) ?? nothing(this.now());
    this.candidates.set(ev.ref, c);
    if (ev.kind === "sound") {
      c.held.push(ev.pcm);
      c.heldMs += msOf(ev.pcm);
      return c.heldMs > (this.rules.holdBy === "sound" ? this.l.leadHoldMs : longestMs(say.text)) ? this.reject(ev.ref, "too-long") : [];
    }
    if (ev.kind === "words") c.report += ev.text;
    if (!startsLike(say.text, c.report)) return this.reject(ev.ref, "unasked");
    if (!enough(say.text, c.report)) return ev.kind === "done" ? this.reject(ev.ref, "unasked") : [];
    this.candidates.delete(ev.ref);
    say.ref = ev.ref;
    say.report = c.report;
    say.held = c.held;
    say.heldMs = c.heldMs;
    if (c.heldMs > 0) this.sounded(say);
    return [...this.release(say, this.covered(say)), ...(ev.kind === "done" ? this.ours(ev, say) : [])];
  }

  private reject(ref: string, why: Dropped): GateOut[] {
    const c = this.candidates.get(ref);
    this.candidates.delete(ref);
    this.refused++;
    this.strays.set(ref, this.now());
    this.told.add(ref);
    return [{ drop: why, ms: c?.heldMs ?? 0, ref }, ...(this.g.cancel !== "none" && this.rules.cancelWhileSaying ? [{ cancel: ref }] : [])];
  }

  private stray(ev: Extract<LiveEvent, { kind: "sound" | "words" | "done" }>, why: Dropped): GateOut[] {
    this.ownDueUntil = -Infinity;
    if (ev.kind === "done") this.strays.delete(ev.ref);
    else this.strays.set(ev.ref, this.now());
    const out: GateOut[] = ev.kind === "sound" ? [{ drop: why, ms: msOf(ev.pcm), ref: ev.ref }] : [];
    const mayCancel = this.g.cancel === "by-ref" || (this.g.cancel === "current" && (!this.say || this.rules.cancelWhileSaying));
    if (ev.kind !== "done" && !this.told.has(ev.ref) && mayCancel) out.push({ cancel: ev.ref });
    this.told.add(ev.ref);
    return out;
  }

  private differs(say: Say, ref: string): GateOut[] {
    if (this.level === "ordered" && this.rules.laterRefMayWin) return this.waitForAnother(say, ref);
    return [...this.cancelOf(say), ...this.dropHeld(say, "differs", ref), ...this.lost(say, ref)];
  }

  private waitForAnother(say: Say, ref: string): GateOut[] {
    const out = this.dropHeld(say, "differs", ref);
    this.strays.set(ref, this.now());
    this.told.add(ref);
    this.refused++;
    Object.assign(say, { ref: undefined, report: "", passedMs: 0, firstSoundAt: undefined, lastSoundAt: undefined, since: this.now() });
    return out;
  }

  private lost(say: Say, ref: string): GateOut[] {
    this.strays.set(ref, this.now());
    this.told.add(ref);
    return this.finish(say, say.passedMs > 0 ? "differently" : "not-said");
  }

  private how(say: Say): SaidHow {
    if (say.report === "") return "unchecked";
    return sameWords(say.text, say.report) ? "as-written" : "differently";
  }

  private sounded(say: Say): void {
    say.firstSoundAt ??= this.now();
    say.lastSoundAt = this.now();
  }

  private covered(say: Say): number {
    if (!this.rules.soundWaitsForWords || this.g.words !== "read" || sameWords(say.text, say.report)) return Infinity;
    return say.report.length * READ_MS_PER_CHAR;
  }

  private release(say: Say, upToMs = Infinity): GateOut[] {
    const out: GateOut[] = [];
    for (let pcm = say.held[0]; pcm && say.passedMs + msOf(pcm) <= upToMs; pcm = say.held[0]) {
      out.push({ pass: pcm });
      say.held.shift();
      say.passedMs += msOf(pcm);
      say.heldMs -= msOf(pcm);
    }
    return out;
  }

  private dropHeld(say: Say, why: Dropped, ref: string): GateOut[] {
    const ms = say.heldMs;
    say.held = [];
    say.heldMs = 0;
    return ms > 0 ? [{ drop: why, ms, ref }] : [];
  }

  private cancelOf(say: Say): GateOut[] {
    if (say.ref) this.told.add(say.ref);
    if (this.g.cancel === "current") return [{ cancel: "" }];
    if (this.g.cancel === "none" || !say.ref) return [];
    return [{ cancel: say.ref }];
  }

  private finish(say: Say, end: SaidHow): GateOut[] {
    if (this.say !== say) return [];
    this.say = undefined;
    for (const ref of this.candidates.keys()) this.strays.set(ref, this.now());
    this.candidates.clear();
    return [{ end }];
  }
}
