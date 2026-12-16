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
import type { EngineSettings } from "../settings/schema.js";
import type { SaveResult } from "../settings/store.js";
import { CHECK_LABELS, decide, evaluate, inQuietHours, unknownSignals, type Check, type CheckId, type PolicyInput } from "./policy.js";
import type { SignalSource } from "./signals.js";
import { splitSentences, speakableText } from "../voice/text.js";
import { ANNOUNCE_BUSY } from "../voice/voice-session.js";
import { ProactiveOfferSchema, type Delivery, type ProactiveAction, type ProactiveOffer, type ProactivityPort, type TriggerKind } from "./types.js";

export const CUE_DELAY_MS = 1500;
export const PICKUP_TIMEOUT_MS = 30_000;
export const IGNORE_AFTER_MS = 10 * 60_000;
export const ITEM_TTL_MS = 12 * 60 * 60_000;
export const OUTBOX_MAX = 20;
export const IGNORES_TO_SILENCE = 2;
export const MAX_TEXT = 200;

/** First sentence, control characters gone, at most MAX_TEXT characters. */
export function oneSentence(text: string): string {
  const first = splitSentences(speakableText(text.replace(/[\u0000-\u001f\u007f]+/g, " ")))[0] ?? "";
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
  /** Dismissed, muted, silenced or its action opened: a reloaded overlay does not get it again. */
  handled: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  settle: ((d: Delivery) => void) | undefined;
}

export interface SpeakerPort {
  /** A voice session is open, unmuted, so the user can stop speech by talking. */
  readonly canSpeakFirst: boolean;
  announce(text: string, opts?: { polite?: boolean; requireUnmuted?: boolean; langFromText?: boolean; onHeard?: (heardAt: number | undefined) => void }): { spoken: boolean; reason?: string };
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

/**
 * "withdrawn": the overlay took the card off screen without the user (a turn drew over it, the
 * window hid): any sentence waiting on the cue is put back to wait for the next "shown". Not an
 * interaction, so an ignored card still counts towards the downgrade.
 */
export const CARD_EVENTS = ["shown", "withdrawn", "opened", "dismissed", "why", "mute_today", "never", "say"] as const;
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
  private readonly d: Required<ProactivityDeps>;

  constructor(deps: ProactivityDeps) {
    this.d = { now: Date.now, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t), ...deps };
  }

  private p(): EngineSettings["proactivity"] {
    return this.d.settings.get().proactivity;
  }

  private mutedToday(p: EngineSettings["proactivity"]): boolean {
    return p.mutedUntil !== null && this.d.now() < Date.parse(p.mutedUntil);
  }

  /**
   * Everything the policy needs, from one settings read. `allSignals`: read the host even when a
   * cheap check already blocks speech (Settings shows every check); otherwise ioreg is not spawned
   * for an offer that ends as a card anyway.
   */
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

  /** Settings → Privacy: every check now (no trigger, so "silenced" is clear). */
  async status(): Promise<StatusView> {
    const p = this.p();
    const checks = evaluate(await this.input(undefined, true)).map((c) => ({ ...c, label: CHECK_LABELS[c.id] }));
    return { level: p.speakFirst, mutedUntil: this.mutedToday(p) ? p.mutedUntil : null, silenced: p.silenced, checks };
  }

  /**
   * The port in-process trigger sources get (the rituals scheduler, the prep worker): answers as
   * soon as the card is queued. A speak attempt waits on the overlay (pickup, cue, up to 30 s)
   * and must not hold a scheduler tick or the prep queue. A dropped offer is logged (reason only).
   */
  readonly port: ProactivityPort = {
    offer: (raw) =>
      new Promise<Delivery>((resolve) => {
        const queued = (): void => resolve({ delivered: "queued", reason: "speak_after_cue" });
        this.offer(raw, queued).then((d) => {
          if (d.delivered === "dropped") console.warn(`[proactivity] offer dropped: ${d.reason}`);
          resolve(d);
        }, () => resolve({ delivered: "dropped", reason: "error" }));
      }),
  };

  /** Decide and deliver. Resolves with the final delivery; `onQueued` fires when a speak attempt starts waiting on the cue. */
  async offer(raw: ProactiveOffer, onQueued?: () => void): Promise<Delivery> {
    if (this.stopped) return { delivered: "dropped", reason: "stopping" };
    const parsed = ProactiveOfferSchema.safeParse(raw);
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
      handled: false,
      timer: undefined,
      settle: undefined,
    };
    this.push(item);
    if (decision.action === "card") return { delivered: "card", reason: decision.reason };
    return new Promise<Delivery>((resolve) => {
      item.settle = resolve;
      this.awaitCue(item);
      onQueued?.();
    });
  }

  /** Wait for the card to be on screen. No pickup (overlay closed or asleep): the card stays, nothing is said. */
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
      const old = this.items.shift();
      if (old) this.finish(old, "card", "outbox_full");
    }
  }

  private prune(): void {
    const now = this.d.now();
    const keep: Item[] = [];
    for (const i of this.items) {
      if (i.expiresAt > now) keep.push(i);
      else this.finish(i, "card", "expired");
    }
    this.items = keep;
  }

  /** End an item's speech attempt (if any) and resolve its offer. Idempotent. */
  private finish(item: Item, state: "card" | "spoken", reason: string): void {
    if (item.timer !== undefined) this.d.clearTimer(item.timer);
    item.timer = undefined;
    if (isPending(item)) item.state = state;
    const settle = item.settle;
    item.settle = undefined;
    settle?.({ delivered: state, reason });
  }

  /**
   * GET /proactive: items after `after`. An unknown epoch (a new or reloaded overlay) gets every
   * item the user has not handled yet. Listing is not showing: the speech waits for "shown".
   */
  list(epoch: string | null, after: number): { epoch: string; items: OutboxItemView[] } {
    this.prune();
    const from = epoch === this.epoch ? after : 0;
    const out = this.items.filter((i) => i.seq > from && !i.handled);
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
    let cut = false;
    const r = this.d.voice.announce(item.text, {
      polite: true,
      requireUnmuted: true,
      langFromText: true,
      // Cut before it was said (talked over, a question or a report took over, the voice failed):
      // not heard, so it can't count as ignored. May run before announce returns.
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

  /** Stop every pending speech attempt that matches. */
  private cancelSpeech(match: (i: Item) => boolean, reason: string): void {
    for (const it of this.items) if (isPending(it) && match(it)) this.finish(it, "card", reason);
  }

  /** POST /proactive/<id> {event}. */
  event(id: string, ev: CardEvent): EventResult {
    const item = this.items.find((i) => i.id === id);
    // "Mute today" needs no item: it still works for a card the daemon no longer has (restarted,
    // expired, pushed out of the outbox).
    if (!item && ev === "mute_today") return this.muteToday();
    if (!item) return { ok: false, status: 404, error: "unknown_item" };
    // The card is on screen (the visual cue, ADR-0022 §4): only now may the sentence follow.
    // Not an interaction: a card nobody touches still counts as ignored.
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
        // The user took the card's action (a ritual started): its sentence no longer fits.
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
        // The user asked to hear it: not speaking first, so only "voice is open" matters.
        // The level now, not only at offer time: "Never" set meanwhile also stops Say it.
        if (!item.canSay || this.p().speakFirst === "never") return { ok: false, status: 409, error: "say_off" };
        if (item.state === "spoken") return { ok: true };
        // Polite: never cut a reply Engine is saying; the user can press again.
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
    for (const it of this.items) this.finish(it, "card", "stopping");
  }
}

function isPending(i: Item): boolean {
  return i.state === "waiting_cue" || i.state === "speaking_soon";
}

const saved = (ok: boolean): EventResult => (ok ? { ok: true } : { ok: false, status: 500, error: "not_saved" });

function view(i: Item): OutboxItemView {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- daemon-only fields stay here
  const { muteKey, expiresAt, interacted, handled, timer, settle, ...v } = i;
  return v;
}
