import { faultOf } from "../../apps/daemon/domains/models/index.js";
import { CHANGED, LiveGate, wordCheck, type GateOut, type GateRules } from "./gate.js";
import { wallClock, type Clock, type Dropped, type LiveAdapter, type LiveCall, type LiveEvent, type LiveGuarantees, type LiveSay, type LiveSeed, type OpenLive, type SaidHow, type SayClass, type SpeechFault } from "./live.js";

export type EndWhy = SpeechFault | "limit" | "slept";
export type TalkEvent =
  | Extract<LiveEvent, { kind: "user-start" | "user-end" | "user-words" | "wants-answer" }>
  | { kind: "dropped"; why: Dropped; ms: number; ref: string }
  | { kind: "said"; how: SaidHow }
  | { kind: "meter"; usd: number | null }
  | { kind: "paused"; why: "mute" | "wait" }
  | { kind: "renewed" }
  | { kind: "ended"; why: EndWhy };

const HEARTBEAT_MS = 1_000;
const SLEPT_MS = 30_000;
const RENEW_AHEAD_MS = 30_000;
export const MUTED_CLOSE_MS = 30_000;
const MIC_WAIT_SAMPLES = 16_000 * 15;
const REMEMBER_CHARS = 600;

export interface LiveTalkOptions {
  adapter: LiveAdapter;
  call: LiveCall;
  label: string;
  voice?: string;
  left?: () => number | undefined;
  clock?: Clock;
  rules?: GateRules;
}

interface Saying {
  onPcm: (pcm: Int16Array) => void;
  over: (how: SaidHow | "broken") => void;
}

export class LiveTalk {
  readonly guarantees: LiveGuarantees;
  readonly label: string;
  readonly model: string;
  readonly spokenBy = { ours: "", theirs: "" };
  private readonly clock: Clock;
  private on: (ev: TalkEvent) => void = () => undefined;
  private langs: readonly string[] = [];
  private gate: LiveGate;
  private line: OpenLive | undefined;
  private opening: Promise<void> | undefined;
  private epoch = 0;
  private openedAt = 0;
  private beatAt: number;
  private stopBeat: (() => void) | undefined;
  private stopGate: (() => void) | undefined;
  private stopMuted: (() => void) | undefined;
  private readonly off = new Set<"mute" | "wait">();
  private waitingMic: Int16Array[] = [];
  private saying: Saying | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private retried = false;
  private vendorUsd: number | null = null;
  private paidUsd = 0;
  private saysUsd = 0;
  private limitReached = false;
  private userSpeaking = false;
  private heard = "";
  private readonly history: LiveSeed[] = [];
  private readonly closed = new AbortController();

  constructor(private readonly opts: LiveTalkOptions) {
    this.guarantees = opts.adapter.guarantees;
    this.label = opts.label;
    this.model = opts.adapter.model;
    this.clock = opts.clock ?? wallClock;
    this.beatAt = this.clock.now();
    this.gate = this.newGate();
  }

  get ended(): boolean {
    return this.closed.signal.aborted;
  }

  get usd(): number | null {
    const price = this.opts.adapter.limits.openUsdPerMin;
    const floor = price === null || !this.line ? 0 : ((this.clock.now() - this.openedAt) / 60_000) * price;
    if (price === null && this.vendorUsd === null && this.paidUsd === 0) return null;
    return this.paidUsd + this.saysUsd + Math.max(floor, this.vendorUsd ?? 0);
  }

  open(on: (ev: TalkEvent) => void, langs: readonly string[]): Promise<void> {
    this.on = on;
    this.langs = langs;
    const left = this.opts.left?.();
    if (left !== undefined && left <= 0) return Promise.resolve(this.end("limit"));
    this.beatAt = this.clock.now();
    this.beat();
    return this.connect().catch((err: unknown) => this.end(faultOf(err)));
  }

  mic(pcm: Int16Array): void {
    if (this.ended || !this.awake() || this.off.size > 0) return;
    if (this.line) return this.line.mic(pcm);
    if (this.waitingMic.reduce((n, p) => n + p.length, 0) < MIC_WAIT_SAMPLES) this.waitingMic.push(pcm);
  }

  say(what: LiveSay, must: SayClass, onPcm: (pcm: Int16Array) => void, signal?: AbortSignal): Promise<SaidHow> {
    const check = wordCheck(this.guarantees, must);
    if (check === "refuse") return Promise.resolve("not-said");
    const run = async (): Promise<SaidHow> => {
      for (;;) {
        if (!(await this.ready(signal))) return "not-said";
        const how = await this.sayOnce(what, check, onPcm, signal);
        if (how !== "broken") {
          this.note("engine", how === "not-said" ? "" : what.text);
          this.on({ kind: "said", how });
          if (this.limitReached) this.end("limit");
          return how;
        }
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  userSpoke(): void {
    this.apply(this.gate.cut());
  }

  pause(why: "mute" | "wait"): void {
    if (this.ended || this.off.has(why)) return;
    this.off.add(why);
    this.waitingMic = [];
    this.userSpeaking = false;
    if (why === "wait") this.note("user", this.heard);
    this.heard = "";
    if (why === "wait") this.hangUp();
    else {
      this.line?.forget();
      this.closeSoonIfPaid();
    }
    this.on({ kind: "paused", why });
  }

  async resume(why: "mute" | "wait"): Promise<void> {
    if (!this.off.delete(why) || this.ended) return;
    if (this.off.size === 0) this.stopMuted?.();
    if (!this.line && this.off.size === 0) await this.connect().catch((err: unknown) => this.end(faultOf(err)));
  }

  hints(langs: readonly string[]): void {
    this.langs = langs;
    this.line?.hints(langs);
  }

  close(): void {
    if (this.ended) return;
    this.hangUp();
    this.closed.abort();
    this.stopBeat?.();
    this.stopMuted?.();
  }

  private end(why: EndWhy): void {
    if (this.ended) return;
    this.close();
    this.on({ kind: "ended", why });
  }

  private newGate(): LiveGate {
    return new LiveGate(this.guarantees, this.opts.adapter.limits, () => this.clock.now(), this.opts.rules ?? CHANGED);
  }

  private connect(): Promise<void> {
    if (this.line) return Promise.resolve();
    if (this.opening) return this.opening;
    const epoch = ++this.epoch;
    this.gate = this.newGate();
    const seedMost = this.opts.adapter.limits.seedTurns * 2;
    const seed = seedMost === 0 ? [] : this.history.slice(-seedMost);
    const opening = this.opts.adapter
      .open({ model: this.model, voice: this.opts.voice ?? "default", langs: this.langs, seed }, this.opts.call, (ev) => {
        if (epoch === this.epoch) this.event(ev);
      })
      .then(
        (line) => {
          if (epoch !== this.epoch || this.ended) return line.close();
          this.line = line;
          this.opening = undefined;
          this.openedAt = this.clock.now();
          this.vendorUsd = null;
          for (const pcm of this.waitingMic.splice(0)) line.mic(pcm);
          this.closeSoonIfPaid();
        },
        (err: unknown) => {
          if (epoch === this.epoch) this.opening = undefined;
          throw err;
        },
      );
    this.opening = opening;
    return opening;
  }

  private hangUp(): void {
    if (this.line) this.paidUsd = Math.max(0, (this.usd ?? 0) - this.saysUsd);
    this.vendorUsd = null;
    this.epoch++;
    this.opening = undefined;
    const line = this.line;
    this.line = undefined;
    this.stopGate?.();
    line?.close();
    const saying = this.saying;
    this.saying = undefined;
    saying?.over("broken");
  }

  private async renew(): Promise<void> {
    this.hangUp();
    await this.connect();
    this.on({ kind: "renewed" });
  }

  private closeSoonIfPaid(afterMs = MUTED_CLOSE_MS): void {
    this.stopMuted?.();
    if (!this.off.has("mute") || this.opts.adapter.limits.openUsdPerMin === null) return;
    this.stopMuted = this.clock.after(afterMs, () => {
      if (!this.off.has("mute")) return;
      if (this.gate.saying) this.closeSoonIfPaid(1_000);
      else this.hangUp();
    });
  }

  private beat(): void {
    this.stopBeat?.();
    this.stopBeat = this.clock.after(HEARTBEAT_MS, () => {
      if (!this.awake()) return;
      if (this.line) this.on({ kind: "meter", usd: this.usd });
      this.checkLimit();
      if (this.ended) return;
      this.beat();
      if (this.dueToRenew() && !this.gate.saying && !this.userSpeaking) void this.renew().catch((err: unknown) => this.end(faultOf(err)));
    });
  }

  private awake(): boolean {
    const now = this.clock.now();
    const gap = now - this.beatAt;
    this.beatAt = now;
    if (gap < SLEPT_MS) return true;
    this.end("slept");
    return false;
  }

  private dueToRenew(): boolean {
    return this.line !== undefined && this.clock.now() - this.openedAt >= (this.line.maxOpenMs ?? this.opts.adapter.limits.maxOpenMs) - RENEW_AHEAD_MS;
  }

  private checkLimit(): void {
    const left = this.opts.left?.();
    const usd = this.usd;
    if (left === undefined || usd === null || usd < left - 1e-9) return;
    this.limitReached = true;
    if (!this.gate.saying) this.end("limit");
  }

  private async ready(signal: AbortSignal | undefined): Promise<boolean> {
    for (;;) {
      if (this.ended || signal?.aborted || this.limitReached) return false;
      if (this.off.delete("wait") || !this.line) {
        try {
          await this.connect();
        } catch (err) {
          this.end(faultOf(err));
        }
        continue;
      }
      if (this.dueToRenew()) {
        await this.renew().catch((err: unknown) => this.end(faultOf(err)));
        continue;
      }
      if (this.gate.mayAsk()) return true;
      await this.wait(this.gate.askAt() - this.clock.now(), signal);
    }
  }

  private wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
      const go = (): void => {
        stop();
        signal?.removeEventListener("abort", go);
        this.closed.signal.removeEventListener("abort", go);
        resolve();
      };
      const stop = this.clock.after(Math.min(Math.max(1, ms), 50), go);
      signal?.addEventListener("abort", go);
      this.closed.signal.addEventListener("abort", go);
    });
  }

  private sayOnce(what: LiveSay, check: "whole" | "prefix" | "after", onPcm: (pcm: Int16Array) => void, signal: AbortSignal | undefined): Promise<SaidHow | "broken"> {
    return new Promise((resolve) => {
      const cut = (): void => this.apply(this.gate.cut());
      this.saying = {
        onPcm,
        over: (how) => {
          signal?.removeEventListener("abort", cut);
          this.saying = undefined;
          resolve(how);
        },
      };
      signal?.addEventListener("abort", cut);
      const tag = `s${++this.seq}`;
      this.spokenBy.ours = `${this.spokenBy.ours} ${what.text}`.slice(-REMEMBER_CHARS);
      this.gate.asked(tag, what.text, check);
      this.line?.say(tag, what);
      this.saysUsd += this.opts.adapter.limits.usdPerSay;
      this.armGate();
    });
  }

  private event(ev: LiveEvent): void {
    if (this.ended || !this.awake()) return;
    switch (ev.kind) {
      case "sound":
      case "words":
      case "done": {
        const saying = this.gate.saying;
        const out = this.gate.on(ev);
        if (ev.kind === "words" && saying) this.spokenBy.theirs = (this.spokenBy.theirs + ev.text).slice(-REMEMBER_CHARS);
        this.apply(out);
        return;
      }
      case "meter":
        this.vendorUsd = ev.usd;
        this.checkLimit();
        return;
      case "closed":
        return this.broken(ev.why);
      case "user-start":
        this.userSpeaking = true;
        break;
      case "user-words":
        this.heard = ev.how === "more" ? this.heard + ev.text : ev.text;
        if (ev.final) this.note("user", this.heard);
        if (this.guarantees.turnEnd === "words") this.gate.userEnded();
        break;
      case "user-end":
        this.userSpeaking = false;
        this.gate.userEnded();
        break;
    }
    if (this.off.size === 0) this.on(ev);
  }

  private broken(why: SpeechFault | "expired"): void {
    this.hangUp();
    if (why !== "expired" && this.retried) return this.end(why);
    if (why !== "expired") this.retried = true;
    if (this.off.size > 0) return;
    void this.connect().then(
      () => this.on({ kind: "renewed" }),
      (err: unknown) => this.end(why === "expired" ? faultOf(err) : why),
    );
  }

  private note(from: "user" | "engine", text: string): void {
    if (from === "engine") {
      if (this.heard) this.note("user", this.heard);
      this.retried = false;
    } else this.heard = "";
    if (text) this.history.push({ from, text });
  }

  private apply(outs: readonly GateOut[]): void {
    for (const out of outs) {
      if ("pass" in out) this.saying?.onPcm(out.pass);
      else if ("cancel" in out) this.line?.cancel(out.cancel || undefined);
      else if ("drop" in out) this.on({ kind: "dropped", why: out.drop, ms: out.ms, ref: out.ref });
      else this.saying?.over(out.end);
    }
    this.armGate();
  }

  private armGate(): void {
    this.stopGate?.();
    const at = this.gate.nextAt();
    if (at !== undefined) this.stopGate = this.clock.after(at - this.clock.now(), () => this.apply(this.gate.tick()));
  }
}
