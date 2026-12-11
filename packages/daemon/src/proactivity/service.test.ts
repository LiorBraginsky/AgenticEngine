import { beforeEach, describe, expect, test } from "bun:test";
import { defaultSettings, parseSettings, type EngineSettings } from "../settings/schema.js";
import type { SaveResult } from "../settings/store.js";
import { SIGNAL_IDS, type HostSignals } from "./policy.js";
import { CUE_DELAY_MS, IGNORE_AFTER_MS, PICKUP_TIMEOUT_MS, Proactivity, oneSentence, type SpeakerPort } from "./service.js";
import type { Delivery, ProactiveOffer } from "./types.js";

/** Manual clock and timers: nothing here sleeps. */
class FakeTime {
  now = new Date(2026, 11, 10, 12, 0, 0).getTime();
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  set = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  clear = (t: ReturnType<typeof setTimeout>): void => {
    this.timers.delete(t as unknown as number);
  };
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
      await flush();
    }
    this.now = end;
    await flush();
  }
  get pending(): number {
    return this.timers.size;
  }
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

class MemSettings {
  value: EngineSettings = defaultSettings();
  saves = 0;
  get(): EngineSettings {
    return structuredClone(this.value);
  }
  save(next: unknown): SaveResult {
    const r = parseSettings(next);
    if (!r.ok) return r;
    this.value = r.value;
    this.saves++;
    return { ok: true, settings: this.get() };
  }
}

class FakeVoice implements SpeakerPort {
  canSpeakFirst = true;
  accept = true;
  busy = false;
  said: { text: string; polite: boolean }[] = [];
  langFromText: boolean[] = [];
  onHeard: ((at: number | undefined) => void)[] = [];
  cutAtOnce = false;
  announce(text: string, opts?: { polite?: boolean; langFromText?: boolean; onHeard?: (at: number | undefined) => void }): { spoken: boolean; reason?: string } {
    this.langFromText.push(opts?.langFromText === true);
    if (opts?.onHeard) this.onHeard.push(opts.onHeard);
    if (this.cutAtOnce) opts?.onHeard?.(undefined);
    if (this.busy && opts?.polite) return { spoken: false, reason: "busy" };
    if (!this.accept) return { spoken: false, reason: "no voice" };
    this.said.push({ text, polite: opts?.polite === true });
    return { spoken: true };
  }
}

const allClear = (): HostSignals => Object.fromEntries(SIGNAL_IDS.map((id) => [id, "clear"])) as HostSignals;
const offer = (over: Partial<ProactiveOffer["trigger"]> = {}, text = "Your draft to Dana is ready. Want to hear it?"): ProactiveOffer => ({
  trigger: { kind: "ritual", id: "run-1", label: "Evening close", muteKey: "ritual-evening", ...over },
  text,
});

let time: FakeTime;
let settings: MemSettings;
let voice: FakeVoice;
let signals: HostSignals;
let p: Proactivity;

beforeEach(() => {
  time = new FakeTime();
  settings = new MemSettings();
  settings.value.proactivity.speakFirst = "armed";
  voice = new FakeVoice();
  signals = allClear();
  p = new Proactivity({
    settings,
    signals: { read: async () => ({ ...signals }) },
    voice,
    now: () => time.now,
    setTimer: time.set,
    clearTimer: time.clear,
  });
});

/** offer(), then let the overlay pick it up and the cue delay pass. */
async function offerAndPickUp(o = offer()): Promise<{ result: Delivery; id: string }> {
  const pending = p.offer(o);
  await flush();
  const { items } = p.list(p.epoch, 0);
  const id = items.at(-1)?.id ?? "";
  p.event(id, "shown");
  await time.advance(CUE_DELAY_MS);
  return { result: await pending, id };
}

describe("offer", () => {
  test("armed and clear: card first, spoken politely after the overlay showed the cue", async () => {
    const pending = p.offer(offer());
    await flush();
    expect(voice.said).toEqual([]); // nothing said before the cue is on screen
    const first = p.list(p.epoch, 0);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]?.state).toBe("waiting_cue");
    // Listed is not shown: a poll whose card waits behind a turn must not make Engine speak.
    await time.advance(CUE_DELAY_MS * 4);
    expect(voice.said).toEqual([]);
    p.event(first.items[0]?.id ?? "", "shown");
    await time.advance(CUE_DELAY_MS);
    expect(await pending).toEqual({ delivered: "spoken", reason: "allowed" });
    expect(voice.said).toEqual([{ text: "Your draft to Dana is ready.", polite: true }]);
  });

  test("level never (the default): a card, nothing said", async () => {
    settings.value.proactivity.speakFirst = "never";
    expect(await p.offer(offer())).toEqual({ delivered: "card", reason: "level" });
    expect(p.list(null, 0).items[0]).toMatchObject({ state: "card", canSay: false });
    await time.advance(PICKUP_TIMEOUT_MS);
    expect(voice.said).toEqual([]);
  });

  test("a card decided by a cheap check never reads the host (no ioreg per offer); status reads it", async () => {
    let reads = 0;
    const q = new Proactivity({ settings, signals: { read: async () => { reads++; return allClear(); } }, voice, now: () => time.now, setTimer: time.set, clearTimer: time.clear });
    settings.value.proactivity.speakFirst = "never";
    expect(await q.offer(offer())).toEqual({ delivered: "card", reason: "level" });
    expect(reads).toBe(0);
    await q.status();
    expect(reads).toBe(1);
    q.stop();
  });

  test("an unknown host signal (no Focus detector) → card with the reason in Why", async () => {
    signals.focus = "unknown";
    expect(await p.offer(offer())).toEqual({ delivered: "card", reason: "focus" });
    expect(p.list(null, 0).items[0]?.why).toContain("Focus");
  });

  test("a muted voice session counts as closed: barge-in could not stop the speech", async () => {
    voice.canSpeakFirst = false;
    expect((await p.offer(offer())).reason).toBe("voice_open");
  });

  test("no pickup by the overlay: the card stays, nothing is said", async () => {
    const pending = p.offer(offer());
    await flush();
    await time.advance(PICKUP_TIMEOUT_MS);
    expect(await pending).toEqual({ delivered: "card", reason: "no_cue" });
    expect(voice.said).toEqual([]);
  });

  test("a Focus that starts during the cue stops the speech (re-check)", async () => {
    const pending = p.offer(offer());
    await flush();
    p.event(p.list(p.epoch, 0).items[0]?.id ?? "", "shown");
    signals.focus = "blocked";
    await time.advance(CUE_DELAY_MS);
    expect(await pending).toEqual({ delivered: "card", reason: "focus" });
    expect(voice.said).toEqual([]);
  });

  test("voice busy (user talking, a reply on its way) → card", async () => {
    voice.accept = false;
    expect((await offerAndPickUp()).result).toEqual({ delivered: "card", reason: "voice_open" });
  });

  test("bad offers are dropped, never shown", async () => {
    expect(await p.offer({ trigger: { kind: "wake" as never, id: "x", label: "" }, text: "hi." })).toEqual({ delivered: "dropped", reason: "bad_offer" });
    expect(await p.offer(offer({}, "   "))).toEqual({ delivered: "dropped", reason: "empty_text" });
    expect(p.list(null, 0).items).toHaveLength(0);
  });

  test("the action passes through to the card unchanged", async () => {
    settings.value.proactivity.speakFirst = "never";
    await p.offer({ ...offer(), action: { kind: "start_ritual", runId: "run-9" } });
    expect(p.list(null, 0).items[0]?.action).toEqual({ kind: "start_ritual", runId: "run-9" });
  });
});

describe("card events", () => {
  test("dismiss during the cue cancels the speech", async () => {
    const pending = p.offer(offer());
    await flush();
    const id = p.list(p.epoch, 0).items[0]?.id ?? "";
    p.event(id, "shown");
    expect(p.event(id, "dismissed")).toEqual({ ok: true });
    await time.advance(CUE_DELAY_MS);
    expect(await pending).toEqual({ delivered: "card", reason: "dismissed" });
    expect(voice.said).toEqual([]);
  });

  test("withdrawn (overlay took the card back): no speech now, not an interaction, spoken after the next shown", async () => {
    const pending = p.offer(offer());
    await flush();
    const id = p.list(p.epoch, 0).items[0]?.id ?? "";
    p.event(id, "shown");
    expect(p.event(id, "withdrawn")).toEqual({ ok: true });
    await time.advance(CUE_DELAY_MS * 4);
    expect(voice.said).toEqual([]);
    expect(p.list(null, 0).items.map((i) => i.id)).toEqual([id]); // not handled: a reload still gets it
    p.event(id, "shown");
    await time.advance(CUE_DELAY_MS);
    expect(await pending).toEqual({ delivered: "spoken", reason: "allowed" });
    expect(voice.said).toHaveLength(1);
  });

  test("opened (the card's action ran) during the cue cancels the sentence", async () => {
    const pending = p.offer(offer());
    await flush();
    const id = p.list(p.epoch, 0).items[0]?.id ?? "";
    p.event(id, "shown");
    p.event(id, "withdrawn"); // the started ritual's turn drew over the card
    expect(p.event(id, "opened")).toEqual({ ok: true });
    await time.advance(PICKUP_TIMEOUT_MS);
    expect(await pending).toEqual({ delivered: "card", reason: "opened" });
    expect(voice.said).toEqual([]);
  });

  test("withdrawn and never shown again: the card stays, nothing is said", async () => {
    const pending = p.offer(offer());
    await flush();
    const id = p.list(p.epoch, 0).items[0]?.id ?? "";
    p.event(id, "shown");
    p.event(id, "withdrawn");
    await time.advance(PICKUP_TIMEOUT_MS);
    expect(await pending).toEqual({ delivered: "card", reason: "no_cue" });
    expect(voice.said).toEqual([]);
  });

  test("withdrawn cards still count as ignored", async () => {
    for (const run of ["run-1", "run-2"]) {
      const pending = p.offer(offer({ id: run }));
      await flush();
      const id = p.list(p.epoch, 0).items.at(-1)?.id ?? "";
      p.event(id, "shown");
      p.event(id, "withdrawn");
      p.event(id, "shown");
      await time.advance(CUE_DELAY_MS);
      expect((await pending).delivered).toBe("spoken");
      await time.advance(IGNORE_AFTER_MS);
    }
    expect(settings.value.proactivity.silenced.map((s) => s.why)).toEqual(["ignored"]);
  });

  test("mute today: saved until next local midnight, blocks the next offer, unmute clears it", async () => {
    settings.value.proactivity.speakFirst = "never";
    await p.offer(offer());
    const id = p.list(null, 0).items[0]?.id ?? "";
    expect(p.event(id, "mute_today")).toEqual({ ok: true });
    const until = settings.value.proactivity.mutedUntil;
    expect(until).toBe(new Date(2026, 11, 11, 0, 0, 0).toISOString());
    settings.value.proactivity.speakFirst = "armed";
    expect((await p.offer(offer())).reason).toBe("muted_today");
    expect(p.unmute()).toBe(true);
    expect(settings.value.proactivity.mutedUntil).toBeNull();
  });

  test("never for this: silences the mute key (other triggers still speak); restore undoes it", async () => {
    const { id } = await offerAndPickUp();
    expect(p.event(id, "never")).toEqual({ ok: true });
    expect(settings.value.proactivity.silenced).toEqual([{ key: "ritual:ritual-evening", label: "Evening close", why: "never" }]);
    expect((await p.offer(offer({ id: "run-2" }))).reason).toBe("silenced");
    expect((await offerAndPickUp(offer({ muteKey: "ritual-morning", label: "Morning" }))).result.delivered).toBe("spoken");
    expect(p.restore("ritual:ritual-evening")).toBe(true);
    expect(settings.value.proactivity.silenced).toEqual([]);
  });

  test("two ignored spoken cues in a row silence the trigger; any interaction resets the count", async () => {
    const a = await offerAndPickUp();
    expect(a.result.delivered).toBe("spoken");
    await time.advance(IGNORE_AFTER_MS);
    const b = await offerAndPickUp(offer({ id: "run-2" }));
    p.event(b.id, "opened"); // interaction: count back to 0
    await time.advance(IGNORE_AFTER_MS);
    await offerAndPickUp(offer({ id: "run-3" }));
    await time.advance(IGNORE_AFTER_MS);
    expect(settings.value.proactivity.silenced).toEqual([]);
    await offerAndPickUp(offer({ id: "run-4" }));
    await time.advance(IGNORE_AFTER_MS);
    expect(settings.value.proactivity.silenced).toEqual([{ key: "ritual:ritual-evening", label: "Evening close", why: "ignored" }]);
  });

  test("say it: on an 'ask each time' card the user can hear it; not with level never; 409 when voice is off", async () => {
    settings.value.proactivity.speakFirst = "once";
    await p.offer(offer());
    const id = p.list(null, 0).items[0]?.id ?? "";
    expect(p.event(id, "say")).toEqual({ ok: true });
    expect(voice.said).toEqual([{ text: "Your draft to Dana is ready.", polite: true }]);
    voice.accept = false;
    await p.offer(offer({ id: "run-2" }));
    const id2 = p.list(null, 0).items[1]?.id ?? "";
    expect(p.event(id2, "say")).toEqual({ ok: false, status: 409, error: "voice_off" });
    voice.accept = true;
    voice.busy = true;
    expect(p.event(id2, "say")).toEqual({ ok: false, status: 409, error: "busy" });
    voice.busy = false;
    settings.value.proactivity.speakFirst = "never";
    await p.offer(offer({ id: "run-3" }));
    const id3 = p.list(null, 0).items[2]?.id ?? "";
    expect(p.event(id3, "say")).toEqual({ ok: false, status: 409, error: "say_off" });
    // Level turned to Never after the card came: Say it stops too.
    expect(p.event(id2, "say")).toEqual({ ok: false, status: 409, error: "say_off" });
  });

  test("unknown item → 404, except Mute today, which needs no item (daemon restarted under the card)", () => {
    expect(p.event("00000000-0000-0000-0000-000000000000", "opened")).toEqual({ ok: false, status: 404, error: "unknown_item" });
    expect(p.event("00000000-0000-0000-0000-000000000000", "mute_today")).toEqual({ ok: true });
    expect(settings.value.proactivity.mutedUntil).toBe(new Date(2026, 11, 11, 0, 0, 0).toISOString());
  });
});

describe("outbox", () => {
  test("after= skips seen items; a foreign epoch (daemon restarted) gets everything", async () => {
    settings.value.proactivity.speakFirst = "never";
    await p.offer(offer());
    await p.offer(offer({ id: "run-2" }));
    const all = p.list("old-epoch", 99);
    expect(all.items.map((i) => i.seq)).toEqual([1, 2]);
    expect(p.list(p.epoch, 1).items.map((i) => i.seq)).toEqual([2]);
  });

  test("a reloaded overlay (unknown epoch) does not get cards the user already handled", async () => {
    settings.value.proactivity.speakFirst = "never";
    await p.offer(offer());
    await p.offer(offer({ id: "run-2" }));
    const [a] = p.list(null, 0).items;
    p.event(a?.id ?? "", "dismissed");
    expect(p.list(null, 0).items.map((i) => i.seq)).toEqual([2]);
  });

  test("stop resolves pending offers and leaves no timer", async () => {
    const pending = p.offer(offer());
    await flush();
    p.stop();
    expect(await pending).toEqual({ delivered: "card", reason: "stopping" });
    expect(time.pending).toBe(0);
    expect(await p.offer(offer())).toEqual({ delivered: "dropped", reason: "stopping" });
  });

  test("status lists every check with a label, silenced triggers, mute only while it lasts", async () => {
    signals.focus = "unknown";
    const s = await p.status();
    expect(s.level).toBe("armed");
    expect(s.checks.find((c) => c.id === "focus")).toMatchObject({ state: "unknown" });
    expect(s.checks.every((c) => c.label.length > 0)).toBe(true);
    settings.value.proactivity.mutedUntil = new Date(time.now - 1000).toISOString();
    expect((await p.status()).mutedUntil).toBeNull();
  });
});

test("oneSentence: first sentence, no control characters, at most 200 characters", () => {
  expect(oneSentence("Done. Also this.")).toBe("Done.");
  expect(oneSentence("a\u0007b\nc")).toBe("a b c");
  expect(oneSentence("x".repeat(500)).length).toBe(200);
  expect(oneSentence("Version 2.5 is out")).toBe("Version 2.5 is out");
});

describe("the daemon's port for trigger sources", () => {
  test("a sentence cut before its end (talked over, a question took over) never counts as ignored", async () => {
    for (const run of ["run-1", "run-2"]) {
      await offerAndPickUp(offer({ id: run }));
      voice.onHeard.at(-1)?.(undefined); // cut
      await time.advance(IGNORE_AFTER_MS);
    }
    expect(settings.value.proactivity.silenced).toEqual([]);
  });

  test("a sentence the voice dropped at once (onHeard before announce returns) never counts as ignored", async () => {
    voice.cutAtOnce = true;
    for (const run of ["run-1", "run-2"]) {
      const { result } = await offerAndPickUp(offer({ id: run }));
      expect(result).toEqual({ delivered: "card", reason: "voice_cut" }); // nothing was heard
      await time.advance(IGNORE_AFTER_MS);
    }
    expect(settings.value.proactivity.silenced).toEqual([]);
  });

  test("speak-first speech is voiced in the text's own language (langFromText)", async () => {
    await offerAndPickUp();
    expect(voice.langFromText).toEqual([true]);
  });

  test("answers as soon as the card is queued; the speech still follows the cue", async () => {
    const d = await p.port.offer(offer());
    expect(d).toEqual({ delivered: "queued", reason: "speak_after_cue" });
    const id = p.list(p.epoch, 0).items[0]?.id ?? "";
    p.event(id, "shown");
    await time.advance(CUE_DELAY_MS);
    expect(voice.said).toHaveLength(1);
  });

  test("a card or a dropped offer answers with its final delivery", async () => {
    settings.value.proactivity.speakFirst = "never";
    expect(await p.port.offer(offer())).toEqual({ delivered: "card", reason: "level" });
    expect(await p.port.offer(offer({}, "  "))).toEqual({ delivered: "dropped", reason: "empty_text" });
  });

  test("a long reminder text is a valid label (cut to 120 characters)", async () => {
    settings.value.proactivity.speakFirst = "never";
    const long = "x".repeat(300);
    expect((await p.port.offer({ trigger: { kind: "reminder", id: "c-1", label: long }, text: "Call the bank." })).delivered).toBe("card");
    const label = p.list(null, 0).items[0]?.trigger.label ?? "";
    expect(label).toHaveLength(120);
    expect(label.endsWith("…")).toBe(true);
    // Cut between graphemes and within the settings cap (120 UTF-16 units): no half emoji or flag.
    await p.port.offer({ trigger: { kind: "reminder", id: "c-2", label: `${"a".repeat(118)}🎉🎉🎉` }, text: "Party." });
    const cut = p.list(null, 0).items[1]?.trigger.label ?? "";
    expect(cut).toBe(`${"a".repeat(118)}…`);
    await p.port.offer({ trigger: { kind: "reminder", id: "c-3", label: "🎉".repeat(100) }, text: "Party." });
    const emoji = p.list(null, 0).items[2]?.trigger.label ?? "";
    expect(emoji).toBe(`${"🎉".repeat(59)}…`);
    expect(emoji.length).toBeLessThanOrEqual(120);
    await p.port.offer({ trigger: { kind: "reminder", id: "c-4", label: "🇺🇦".repeat(40) }, text: "Flags." });
    expect(p.list(null, 0).items[3]?.trigger.label).toBe(`${"🇺🇦".repeat(29)}…`); // never half a flag
    await p.port.offer({ trigger: { kind: "reminder", id: "c-5", label: `a${"\u0301".repeat(300)}` }, text: "Marks." });
    expect(p.list(null, 0).items[4]?.trigger.label).toBe(`a${"\u0301".repeat(118)}…`); // one huge cluster keeps text
    // "Never for this" on such a card still saves (the label fits settings).
    expect(p.event(p.list(null, 0).items[2]?.id ?? "", "never")).toEqual({ ok: true });
  });
});
