import type { OutboxItem, ProactiveStatus } from "@agentic/contracts";
import { background } from "@agentic/kernel";
import { randomUUID } from "node:crypto";
import type { EngineSettings, SaveResult } from "../settings/index.js";
import { CHECK_LABELS, decide, evaluate, inQuietHours, unknownSignals, type Check, type CheckId, type PolicyInput } from "./policy.js";
import type { SignalSource } from "./signals.js";
import { AtPause } from "./at-pause.js";
import { ANNOUNCE_BUSY, MAX_SPOKEN_SENTENCES, speakableText, splitSentences } from "../voice/index.js";
import { ProactiveOfferSchema, type CardWatch, type Delivery, type ProactiveOffer, type ProactivityPort } from "./types.js";

export const CUE_DELAY_MS = 1500;
export const PICKUP_TIMEOUT_MS = 30_000;
export const IGNORE_AFTER_MS = 10 * 60_000;
export const ITEM_TTL_MS = 12 * 60 * 60_000;
export const OUTBOX_MAX = 20;
export const IGNORES_TO_SILENCE = 2;
export const MAX_TEXT = 200;

const TASK_WORDS_MAX = 400;

const plain = (text: string): string => speakableText(text.replace(/[\u0000-\u001f\u007f]+/g, " "));
const cutTo = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1).toWellFormed().trimEnd()}…`);
const clean = (text: string): string => cutTo(plain(text), TASK_WORDS_MAX);

export function oneSentence(text: string): string {
  return cutTo(splitSentences(plain(text))[0] ?? "", MAX_TEXT);
}

export type ItemState = "card" | "waiting_cue" | "speaking_soon" | "spoken";

export type OutboxItemView = OutboxItem;

interface Item extends OutboxItemView {
  muteKey: string;
  expiresAt: number;
  interacted: boolean;
  handled: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  settle: ((d: Delivery) => void) | undefined;
  watch: CardWatch | undefined;
}

export interface SpeakerPort {
  readonly canSpeakFirst: boolean;
  announce(text: string, opts?: { polite?: boolean; requireUnmuted?: boolean; langFromText?: boolean; onHeard?: (heardAt: number | undefined) => void; onCut?: () => void }): { spoken: boolean; reason?: string };
}

export interface SettingsPort {
  get(): EngineSettings;
  save(next: unknown): SaveResult;
}

export interface ProactivityDeps {
  settings: SettingsPort;
  signals: SignalSource;
  voice: SpeakerPort;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
}

export const CARD_EVENTS = ["shown", "withdrawn", "opened", "dismissed", "why", "mute_today", "never", "say"] as const;
export type CardEvent = (typeof CARD_EVENTS)[number];
export type EventResult = { ok: true } | { ok: false; status: 404 | 409 | 500; error: string };

export interface StatusView extends Omit<ProactiveStatus, "checks"> {
  checks: (Check & { label: string })[];
}

function nextLocalMidnight(now: number): string {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.toISOString();
}

function localMinutes(now: number): number {
  const d = new Date(now);
  return d.getHours() * 60 + d.getMinutes();
}

const TASK_WHY = "You gave Engine this task. It tells you aloud only while a voice conversation is open and the microphone is on.";

const LEVEL_WHY: Record<EngineSettings["proactivity"]["speakFirst"], string> = {
  never: "Speak first is off (Settings → Voice and language)",
  once: "Speak first is set to ask each time",
  armed: "Speak first is on for your triggers",
};

export class Proactivity implements ProactivityPort {
  readonly epoch = randomUUID();
  private seq = 0;
  private items: Item[] = [];
  private readonly pushedOut = new Map<string, CardWatch>();
  private readonly ignores = new Map<string, number>();
  private stopped = false;
  private readonly d: Required<ProactivityDeps>;
  private readonly atPause: AtPause;

  constructor(deps: ProactivityDeps) {
    this.d = { now: Date.now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t), ...deps };
    this.atPause = new AtPause(this.d);
  }

  private p(): EngineSettings["proactivity"] {
    return this.d.settings.get().proactivity;
  }

  private mutedToday(p: EngineSettings["proactivity"]): boolean {
    return p.mutedUntil !== null && this.d.now() < Date.parse(p.mutedUntil);
  }

  private async input(muteKey: string | undefined, allSignals = false): Promise<PolicyInput> {
    const p = this.p();
    const base = {
      level: p.speakFirst,
      nowMinutes: localMinutes(this.d.now()),
      quietHours: p.quietHours,
      privatePlace: p.privatePlace,
      mutedToday: this.mutedToday(p),
      silenced: muteKey !== undefined && p.silenced.some((s) => s.key === muteKey),
      voiceOpen: this.d.voice.canSpeakFirst,
    };
    const cheapBlock = base.level !== "armed" || base.mutedToday || base.silenced || !base.voiceOpen || inQuietHours(base.nowMinutes, base.quietHours);
    return { ...base, signals: cheapBlock && !allSignals ? unknownSignals() : await this.d.signals.read() };
  }

  async status(): Promise<StatusView> {
    const p = this.p();
    const checks = evaluate(await this.input(undefined, true)).map((c) => ({ ...c, label: CHECK_LABELS[c.id] }));
    return { level: p.speakFirst, mutedUntil: this.mutedToday(p) ? p.mutedUntil : null, silenced: p.silenced, checks };
  }

  readonly port: ProactivityPort = {
    offer: (raw, watch) =>
      new Promise<Delivery>((resolve) => {
        const queued = (): void => resolve({ delivered: "queued", reason: "speak_after_cue" });
        this.offer(raw, watch, queued).then((d) => {
          if (d.delivered === "dropped") console.warn(`[proactivity] offer dropped: ${d.reason}`);
          resolve(d);
        }, () => resolve({ delivered: "dropped", reason: "error" }));
      }),
  };

  async offer(raw: ProactiveOffer, watch?: CardWatch, onQueued?: () => void): Promise<Delivery> {
    if (this.stopped) return { delivered: "dropped", reason: "stopping" };
    const parsed = ProactiveOfferSchema.safeParse(raw);
    if (!parsed.success) return { delivered: "dropped", reason: "bad_offer" };
    const o = parsed.data;
    const text = o.trigger.kind === "task" ? clean(o.text) : oneSentence(o.text);
    if (text.length === 0) return { delivered: "dropped", reason: "empty_text" };
    const muteKey = `${o.trigger.kind}:${o.trigger.muteKey ?? o.trigger.id}`;
    const level = this.p().speakFirst;
    const push = (state: ItemState, why: string, cardWatch?: CardWatch): Item => {
      const now = this.d.now();
      const item: Item = {
        id: randomUUID(),
        seq: ++this.seq,
        createdAt: new Date(now).toISOString(),
        text,
        trigger: { kind: o.trigger.kind, label: o.trigger.label },
        ...(o.action ? { action: o.action } : {}),
        state,
        canSay: level !== "never",
        why,
        muteKey,
        expiresAt: now + ITEM_TTL_MS,
        interacted: false,
        handled: false,
        timer: undefined,
        settle: undefined,
        watch: cardWatch,
      };
      this.push(item);
      return item;
    };
    if (o.trigger.kind === "task" && !(o.action?.kind === "open_task" && o.action.asks === true)) {
      onQueued?.();
      const notice = push("spoken", TASK_WHY);
      const told = await this.atPause.say(text, () => this.mayTell(muteKey));
      if (told && splitSentences(text).length <= MAX_SPOKEN_SENTENCES) return { delivered: "spoken", reason: "allowed" };
      if (this.stopped) return { delivered: "dropped", reason: "stopping" };
      notice.handled = true;
      push("card", TASK_WHY, watch);
      return { delivered: "card", reason: told ? "too_long" : "voice_open" };
    }
    const decision = decide(await this.input(muteKey));
    if (this.stopped) return { delivered: "dropped", reason: "stopping" };
    const item = push(decision.action === "speak" ? "waiting_cue" : "card", this.why(level, o.trigger.label, decision.reason), watch);
    if (decision.action === "card") return { delivered: "card", reason: decision.reason };
    return new Promise<Delivery>((resolve) => {
      item.settle = resolve;
      this.awaitCue(item);
      onQueued?.();
    });
  }

  private async mayTell(muteKey: string): Promise<boolean> {
    const { locked } = await this.d.signals.read();
    const p = this.p();
    return locked !== "blocked" && !this.mutedToday(p) && !p.silenced.some((s) => s.key === muteKey);
  }

  private awaitCue(item: Item): void {
    if (item.timer !== undefined) this.d.clearTimer(item.timer);
    item.state = "waiting_cue";
    item.timer = this.d.setTimer(() => this.finish(item, "card", "no_cue"), PICKUP_TIMEOUT_MS);
  }

  private why(level: EngineSettings["proactivity"]["speakFirst"], label: string, reason: CheckId | "allowed"): string {
    const trigger = `Trigger: ${label || "your trigger"}.`;
    if (reason === "allowed") return `${LEVEL_WHY[level]}. ${trigger} Every check passed.`;
    if (reason === "level") return `${LEVEL_WHY[level]}. ${trigger}`;
    return `${LEVEL_WHY[level]}. ${trigger} Stayed silent: "${CHECK_LABELS[reason]}" is not confirmed.`;
  }

  private push(item: Item): void {
    this.prune();
    this.items.push(item);
    while (this.items.length > OUTBOX_MAX) {
      const [old] = this.items.splice(Math.max(0, this.items.findIndex((i) => i.handled)), 1);
      if (!old) return;
      if (old.watch) this.pushedOut.set(old.id, old.watch);
      for (const id of [...this.pushedOut.keys()].slice(0, -OUTBOX_MAX)) this.pushedOut.delete(id);
      this.leave(old, "outbox_full");
    }
  }

  private prune(): void {
    const now = this.d.now();
    const keep: Item[] = [];
    for (const i of this.items) {
      if (i.expiresAt <= now) this.leave(i, "expired");
      else if (i.watch?.wanted() === false) this.leave(i, "not_wanted");
      else keep.push(i);
    }
    this.items = keep;
  }

  private leave(item: Item, reason: string): void {
    this.finish(item, "card", reason);
    item.watch?.gone();
    item.watch = undefined;
  }

  private finish(item: Item, state: "card" | "spoken", reason: string): void {
    if (item.timer !== undefined) this.d.clearTimer(item.timer);
    item.timer = undefined;
    if (isPending(item)) item.state = state;
    const settle = item.settle;
    item.settle = undefined;
    settle?.({ delivered: state, reason });
  }

  list(epoch: string | null, after: number): { epoch: string; items: OutboxItemView[] } {
    this.prune();
    const from = epoch === this.epoch ? after : 0;
    const out = this.items.filter((i) => i.seq > from && !i.handled);
    return { epoch: this.epoch, items: out.map(view) };
  }

  private cueShown(item: Item): void {
    if (item.timer !== undefined) this.d.clearTimer(item.timer);
    item.state = "speaking_soon";
    item.timer = this.d.setTimer(() => background(this.speak(item), "proactivity"), CUE_DELAY_MS);
  }

  private async speak(item: Item): Promise<void> {
    item.timer = undefined;
    this.prune();
    if (this.stopped || item.state !== "speaking_soon") return;
    const decision = decide(await this.input(item.muteKey));
    if (item.state !== "speaking_soon") return;
    if (decision.action !== "speak") return this.finish(item, "card", decision.reason);
    let cut = false;
    const r = this.d.voice.announce(item.text, {
      polite: true,
      requireUnmuted: true,
      langFromText: true,
      onHeard: (heardAt) => {
        if (heardAt !== undefined) return;
        cut = true;
        if (item.state === "spoken" && item.timer !== undefined) {
          this.d.clearTimer(item.timer);
          item.timer = undefined;
        }
      },
    });
    if (!r.spoken) return this.finish(item, "card", "voice_open");
    if (cut) return this.finish(item, "card", "voice_cut");
    this.finish(item, "spoken", "allowed");
    item.timer = this.d.setTimer(() => this.ignored(item), IGNORE_AFTER_MS);
  }

  private ignored(item: Item): void {
    item.timer = undefined;
    if (item.interacted || this.stopped) return;
    const n = (this.ignores.get(item.muteKey) ?? 0) + 1;
    this.ignores.set(item.muteKey, n);
    if (n >= IGNORES_TO_SILENCE) {
      this.ignores.delete(item.muteKey);
      this.addSilenced(item, "ignored");
    }
  }

  private interacted(item: Item): void {
    item.interacted = true;
    this.ignores.delete(item.muteKey);
    if (item.state === "spoken" && item.timer !== undefined) {
      this.d.clearTimer(item.timer);
      item.timer = undefined;
    }
  }

  private writeProactivity(change: (p: EngineSettings["proactivity"]) => void): boolean {
    const s = this.d.settings.get();
    change(s.proactivity);
    const r = this.d.settings.save(s);
    if (!r.ok) console.error(`[proactivity] could not save: ${r.issues.join("; ")}`);
    return r.ok;
  }

  private addSilenced(item: Item, why: "never" | "ignored"): boolean {
    if (this.p().silenced.some((s) => s.key === item.muteKey)) return true;
    return this.writeProactivity((p) => {
      p.silenced = [...p.silenced, { key: item.muteKey, label: item.trigger.label, why }].slice(-100);
    });
  }

  private cancelSpeech(match: (i: Item) => boolean, reason: string): void {
    for (const it of this.items) if (isPending(it) && match(it)) this.finish(it, "card", reason);
  }

  event(id: string, ev: CardEvent): EventResult {
    const item = this.items.find((i) => i.id === id);
    if (!item && ev !== "withdrawn") this.pushedOut.get(id)?.seen();
    if (!item && ev === "mute_today") return this.muteToday();
    if (!item) return { ok: false, status: 404, error: "unknown_item" };
    if (ev !== "withdrawn") {
      item.watch?.seen();
      item.watch = undefined;
    }
    if (ev === "shown") {
      if (item.state === "waiting_cue") this.cueShown(item);
      return { ok: true };
    }
    if (ev === "withdrawn") {
      if (item.state === "speaking_soon") this.awaitCue(item);
      return { ok: true };
    }
    this.interacted(item);
    if (ev !== "why" && ev !== "say") item.handled = true;
    switch (ev) {
      case "opened":
        this.cancelSpeech((i) => i === item, "opened");
        return { ok: true };
      case "why":
        return { ok: true };
      case "dismissed":
        this.cancelSpeech((i) => i === item, "dismissed");
        return { ok: true };
      case "mute_today":
        return this.muteToday();
      case "never":
        this.cancelSpeech((i) => i.muteKey === item.muteKey, "silenced");
        return saved(this.addSilenced(item, "never"));
      case "say": {
        if (!item.canSay || this.p().speakFirst === "never") return { ok: false, status: 409, error: "say_off" };
        if (item.state === "spoken") return { ok: true };
        const r = this.d.voice.announce(item.text, { polite: true, langFromText: true });
        if (!r.spoken) return { ok: false, status: 409, error: r.reason === ANNOUNCE_BUSY ? "busy" : "voice_off" };
        this.finish(item, "spoken", "said_on_request");
        item.state = "spoken";
        return { ok: true };
      }
    }
  }

  private muteToday(): EventResult {
    this.cancelSpeech(() => true, "muted_today");
    const until = nextLocalMidnight(this.d.now());
    return saved(this.writeProactivity((p) => { p.mutedUntil = until; }));
  }

  unmute(): boolean {
    return this.writeProactivity((p) => { p.mutedUntil = null; });
  }

  restore(key: string): boolean {
    this.ignores.delete(key);
    return this.writeProactivity((p) => { p.silenced = p.silenced.filter((s) => s.key !== key); });
  }

  stop(): void {
    this.stopped = true;
    this.atPause.stop();
    for (const it of this.items) this.finish(it, "card", "stopping");
  }
}

function isPending(i: Item): boolean {
  return i.state === "waiting_cue" || i.state === "speaking_soon";
}

const saved = (ok: boolean): EventResult => (ok ? { ok: true } : { ok: false, status: 500, error: "not_saved" });

function view(i: Item): OutboxItemView {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- daemon-only fields stay here
  const { muteKey, expiresAt, interacted, handled, timer, settle, watch, ...v } = i;
  return v;
}
