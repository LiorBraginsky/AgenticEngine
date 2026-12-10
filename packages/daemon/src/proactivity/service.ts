/**
 * Proactivity: the daemon side of "speak first, with permission" (spec proactivity-speak-first).
 *
 * offer() → decide (policy.ts) → outbox item. A card is final at once. A speak decision waits
 * until the overlay has picked the item up (the visual cue comes first, ADR-0022 §4), then
 * CUE_DELAY_MS later re-checks everything and says one sentence, politely (never over the user or
 * a reply). One attempt per offer. Card events (why, mute today, never for this, say it) and the
 * two-ignored-cues downgrade write settings.proactivity through the store.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { EngineSettings } from "../settings/schema.js";
import type { SaveResult } from "../settings/store.js";
import { CHECK_LABELS, decide, evaluate, type Check, type CheckId, type PolicyInput } from "./policy.js";
import type { SignalSource } from "./signals.js";
import { TRIGGER_KINDS, type Delivery, type ProactiveAction, type ProactiveOffer, type ProactivityPort, type TriggerKind } from "./types.js";

export const CUE_DELAY_MS = 1500;
export const PICKUP_TIMEOUT_MS = 30_000;
export const IGNORE_AFTER_MS = 10 * 60_000;
export const ITEM_TTL_MS = 12 * 60 * 60_000;
export const OUTBOX_MAX = 20;
export const IGNORES_TO_SILENCE = 2;
export const MAX_TEXT = 200;

const Offer = z.object({
  trigger: z.object({
    kind: z.enum(TRIGGER_KINDS),
    id: z.string().min(1).max(200),
    label: z.string().max(120),
    muteKey: z.string().min(1).max(200).optional(),
  }),
  text: z.string().max(4000),
  action: z
    .union([
      z.object({ kind: z.literal("start_ritual"), runId: z.string().min(1).max(200) }),
      z.object({ kind: z.literal("open_commitments") }),
    ])
    .optional(),
});

/** First sentence, control characters gone, at most MAX_TEXT characters. */
export function oneSentence(text: string): string {
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  const m = /^.*?[.!?…](?=\s|$)/u.exec(clean);
  const first = m ? m[0] : clean;
  return first.length <= MAX_TEXT ? first : `${first.slice(0, MAX_TEXT - 1).trimEnd()}…`;
}

export type ItemState = "card" | "waiting_cue" | "speaking_soon" | "spoken";

/** What the overlay gets for one item (GET /proactive). */
export interface OutboxItemView {
  id: string;
  seq: number;
  createdAt: string;
  text: string;
  trigger: { kind: TriggerKind; label: string };
  action?: ProactiveAction;
  state: ItemState;
  /** Shows "Say it": the user may ask to hear this card. */
  canSay: boolean;
  /** "Why?" answer, ready to show. */
  why: string;
}

interface Item extends OutboxItemView {
  muteKey: string;
  expiresAt: number;
  interacted: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  settle: ((d: Delivery) => void) | undefined;
}

export interface SpeakerPort {
  /** A voice session is open, unmuted, so the user can stop speech by talking. */
  readonly canSpeakFirst: boolean;
  announce(text: string, opts?: { polite?: boolean }): { spoken: boolean; reason?: string };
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

export const CARD_EVENTS = ["opened", "dismissed", "why", "mute_today", "never", "say"] as const;
export type CardEvent = (typeof CARD_EVENTS)[number];
export type EventResult = { ok: true } | { ok: false; status: 404 | 409 | 500; error: string };

export interface StatusView {
  level: EngineSettings["proactivity"]["speakFirst"];
  mutedUntil: string | null;
  silenced: EngineSettings["proactivity"]["silenced"];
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

const LEVEL_WHY: Record<EngineSettings["proactivity"]["speakFirst"], string> = {
  never: "Speak first is off (Settings → Privacy)",
  once: "Speak first is set to ask each time",
  armed: "Speak first is on for your triggers",
};

export class Proactivity implements ProactivityPort {
  /** Changes on every daemon start, so the overlay's cursor from a previous run is not trusted. */
  readonly epoch = randomUUID();
  private seq = 0;
  private items: Item[] = [];
  private readonly ignores = new Map<string, number>();
  private stopped = false;
  private readonly d: Required<Omit<ProactivityDeps, "settings" | "signals" | "voice">> & ProactivityDeps;

  constructor(deps: ProactivityDeps) {
    this.d = {
      now: Date.now,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t),
      ...deps,
    };
  }

  private p(): EngineSettings["proactivity"] {
    return this.d.settings.get().proactivity;
  }

  private mutedToday(): boolean {
    const u = this.p().mutedUntil;
    return u !== null && this.d.now() < Date.parse(u);
  }

  private silenced(key: string): boolean {
    return this.p().silenced.some((s) => s.key === key);
  }

  private async input(muteKey: string | undefined): Promise<PolicyInput> {
    const p = this.p();
    return {
      level: p.speakFirst,
      signals: await this.d.signals.read(),
      nowMinutes: localMinutes(this.d.now()),
      quietHours: p.quietHours,
      privatePlace: p.privatePlace,
      mutedToday: this.mutedToday(),
      silenced: muteKey !== undefined && this.silenced(muteKey),
      voiceOpen: this.d.voice.canSpeakFirst,
    };
  }

  /** Settings → Privacy: every check now (no trigger, so "silenced" is clear). */
  async status(): Promise<StatusView> {
    const p = this.p();
    const checks = evaluate(await this.input(undefined)).map((c) => ({ ...c, label: CHECK_LABELS[c.id] }));
    return { level: p.speakFirst, mutedUntil: this.mutedToday() ? p.mutedUntil : null, silenced: p.silenced, checks };
  }

  async offer(raw: ProactiveOffer): Promise<Delivery> {
    if (this.stopped) return { delivered: "dropped", reason: "stopping" };
    const parsed = Offer.safeParse(raw);
    if (!parsed.success) return { delivered: "dropped", reason: "bad_offer" };
    const o = parsed.data;
    const text = oneSentence(o.text);
    if (text.length === 0) return { delivered: "dropped", reason: "empty_text" };
    const muteKey = `${o.trigger.kind}:${o.trigger.muteKey ?? o.trigger.id}`;
    const decision = decide(await this.input(muteKey));
    if (this.stopped) return { delivered: "dropped", reason: "stopping" };
    const now = this.d.now();
    const level = this.p().speakFirst;
    const item: Item = {
      id: randomUUID(),
      seq: ++this.seq,
      createdAt: new Date(now).toISOString(),
      text,
      trigger: { kind: o.trigger.kind, label: o.trigger.label },
      ...(o.action ? { action: o.action } : {}),
      state: decision.action === "speak" ? "waiting_cue" : "card",
      canSay: level !== "never",
      why: this.why(level, o.trigger.label, decision.reason),
      muteKey,
      expiresAt: now + ITEM_TTL_MS,
      interacted: false,
      timer: undefined,
      settle: undefined,
    };
    this.push(item);
    if (decision.action === "card") return { delivered: "card", reason: decision.reason };
    return new Promise<Delivery>((resolve) => {
      item.settle = resolve;
      // No pickup (overlay closed or asleep): the card stays, nothing is said.
      item.timer = this.d.setTimer(() => this.finish(item, "card", "no_cue"), PICKUP_TIMEOUT_MS);
    });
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
      const old = this.items.shift();
      if (old) this.finish(old, "card", "outbox_full");
    }
  }

  private prune(): void {
    const now = this.d.now();
    for (const it of this.items.filter((i) => i.expiresAt <= now)) this.finish(it, "card", "expired");
    this.items = this.items.filter((i) => i.expiresAt > now);
  }

  /** End an item's speech attempt (if any) and resolve its offer. Idempotent. */
  private finish(item: Item, state: "card" | "spoken", reason: string): void {
    if (item.timer !== undefined) this.d.clearTimer(item.timer);
    item.timer = undefined;
    if (item.state === "waiting_cue" || item.state === "speaking_soon") item.state = state;
    const settle = item.settle;
    item.settle = undefined;
    settle?.({ delivered: state, reason });
  }

  /** GET /proactive: items after `after` (all of them when the epoch is not ours). Marks the cue as shown. */
  list(epoch: string | null, after: number): { epoch: string; items: OutboxItemView[] } {
    this.prune();
    const from = epoch === this.epoch ? after : 0;
    const out = this.items.filter((i) => i.seq > from);
    for (const it of out) if (it.state === "waiting_cue") this.cueShown(it);
    return { epoch: this.epoch, items: out.map(view) };
  }

  private cueShown(item: Item): void {
    if (item.timer !== undefined) this.d.clearTimer(item.timer);
    item.state = "speaking_soon";
    item.timer = this.d.setTimer(() => void this.speak(item), CUE_DELAY_MS);
  }

  private async speak(item: Item): Promise<void> {
    item.timer = undefined;
    if (this.stopped || item.state !== "speaking_soon") return;
    // Re-check everything: mute, never, Focus or a call may have started during the cue.
    const decision = decide(await this.input(item.muteKey));
    if (item.state !== "speaking_soon") return; // dismissed / muted meanwhile
    if (decision.action !== "speak") return this.finish(item, "card", decision.reason);
    const r = this.d.voice.announce(item.text, { polite: true });
    if (!r.spoken) return this.finish(item, "card", "voice_open");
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
    if (this.silenced(item.muteKey)) return true;
    return this.writeProactivity((p) => {
      p.silenced = [...p.silenced, { key: item.muteKey, label: item.trigger.label, why }].slice(-100);
    });
  }

  /** Stop every pending speech attempt that matches. */
  private cancelSpeech(match: (i: Item) => boolean, reason: string): void {
    for (const it of this.items) if ((it.state === "waiting_cue" || it.state === "speaking_soon") && match(it)) this.finish(it, "card", reason);
  }

  /** POST /proactive/<id> {event}. */
  event(id: string, ev: CardEvent): EventResult {
    const item = this.items.find((i) => i.id === id);
    if (!item) return { ok: false, status: 404, error: "unknown_item" };
    this.interacted(item);
    switch (ev) {
      case "opened":
      case "why":
        return { ok: true };
      case "dismissed":
        this.cancelSpeech((i) => i === item, "dismissed");
        return { ok: true };
      case "mute_today": {
        this.cancelSpeech(() => true, "muted_today");
        const until = nextLocalMidnight(this.d.now());
        return this.writeProactivity((p) => { p.mutedUntil = until; }) ? { ok: true } : { ok: false, status: 500, error: "not_saved" };
      }
      case "never":
        this.cancelSpeech((i) => i.muteKey === item.muteKey, "silenced");
        return this.addSilenced(item, "never") ? { ok: true } : { ok: false, status: 500, error: "not_saved" };
      case "say": {
        // The user asked to hear it: not speaking first, so only "voice is open" matters.
        if (!item.canSay) return { ok: false, status: 409, error: "say_off" };
        if (item.state === "spoken") return { ok: true };
        const r = this.d.voice.announce(item.text);
        if (!r.spoken) return { ok: false, status: 409, error: "voice_off" };
        this.finish(item, "spoken", "said_on_request");
        item.state = "spoken";
        return { ok: true };
      }
    }
  }

  /** Settings → Privacy: Unmute (daemon-side, so a stale settings window cannot undo a mute). */
  unmute(): boolean {
    return this.writeProactivity((p) => { p.mutedUntil = null; });
  }

  /** Settings → Privacy: Restore one silenced trigger. */
  restore(key: string): boolean {
    this.ignores.delete(key);
    return this.writeProactivity((p) => { p.silenced = p.silenced.filter((s) => s.key !== key); });
  }

  stop(): void {
    this.stopped = true;
    for (const it of this.items) {
      this.finish(it, "card", "stopping");
      if (it.timer !== undefined) this.d.clearTimer(it.timer);
      it.timer = undefined;
    }
  }
}

function view(i: Item): OutboxItemView {
  return {
    id: i.id,
    seq: i.seq,
    createdAt: i.createdAt,
    text: i.text,
    trigger: i.trigger,
    ...(i.action ? { action: i.action } : {}),
    state: i.state,
    canSay: i.canSay,
    why: i.why,
  };
}
