import { afterEach, beforeEach, expect, test } from "bun:test";
import { defaultSettings, type EngineSettings } from "../settings/index.js";
import { ANNOUNCE_BUSY } from "../voice/index.js";
import { PAUSE_LOOK_MS, PAUSE_WITHIN_MS } from "./at-pause.js";
import { unknownSignals, type CheckState } from "./policy.js";
import { IGNORE_AFTER_MS, Proactivity } from "./service.js";
import type { ProactiveOffer } from "./types.js";

const WORDS = "Bear is the cheapest. The table is in Documents.";
const ended = (id = "t1"): ProactiveOffer => ({ trigger: { kind: "task", id, label: "Background tasks", muteKey: "all" }, text: WORDS, action: { kind: "open_task", taskId: "11111111-1111-4111-8111-000000000001" } });

let now: number;
let timers: { at: number; fn: () => void }[];
let refusal: string | undefined;
let locked: CheckState;
let said: string[];
let heard: ((at: number | undefined) => void)[];
let value: EngineSettings;
let p: Proactivity;

const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
async function advance(ms: number): Promise<void> {
  for (const end = now + ms; now < end; ) {
    now = Math.min(end, ...timers.map((t) => t.at));
    const due = timers.filter((t) => t.at <= now);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) t.fn();
    await settle();
  }
}

beforeEach(() => {
  now = new Date(2026, 11, 10, 23, 0, 0).getTime();
  timers = [];
  refusal = undefined;
  locked = "unknown";
  said = [];
  heard = [];
  value = defaultSettings();
  p = new Proactivity({
    settings: { get: () => structuredClone(value), save: (next) => { value = next as EngineSettings; return { ok: true, settings: value }; } },
    signals: { read: async () => ({ ...unknownSignals(), locked }) },
    voice: {
      canSpeakFirst: true,
      announce: (text, opts) => {
        if (refusal !== undefined) return { spoken: false, reason: refusal };
        said.push(text);
        if (opts?.onHeard) heard.push(opts.onHeard);
        return { spoken: true };
      },
    },
    now: () => now,
    setTimer: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return t as unknown as ReturnType<typeof setTimeout>; },
    clearTimer: (h) => { timers = timers.filter((t) => t !== (h as unknown)); },
  });
});
afterEach(() => { p.stop(); });

const cards = (): string[] => p.list(null, 0).items.map((i) => `${i.state}: ${i.text}`);

test("in an open conversation an ended task is told whole, with Speak first off, at night, and leaves no card", async () => {
  expect(value.proactivity.speakFirst).toBe("never");
  const result = p.offer(ended());
  await settle();
  expect(said).toEqual([WORDS]);
  heard[0]!(now);
  expect(await result).toEqual({ delivered: "spoken", reason: "allowed" });
  expect(cards()).toEqual([]);
});

test("it waits for a pause", async () => {
  refusal = ANNOUNCE_BUSY;
  void p.offer(ended());
  await advance(5 * PAUSE_LOOK_MS);
  expect([said, cards()]).toEqual([[], []]);
  refusal = undefined;
  await advance(PAUSE_LOOK_MS);
  expect(said).toEqual([WORDS]);
});

test("no pause in time: a silent card, and nothing is said later", async () => {
  refusal = ANNOUNCE_BUSY;
  void p.offer(ended());
  await advance(PAUSE_WITHIN_MS + PAUSE_LOOK_MS);
  refusal = undefined;
  await advance(PAUSE_LOOK_MS * 5);
  expect(said).toEqual([]);
  expect(cards()).toEqual([`card: ${WORDS}`]);
});

test.each(["muted", "Engine voice is not on (no open voice session)"])("%s: a silent card at once", async (reason) => {
  refusal = reason;
  expect((await p.offer(ended())).delivered).toBe("card");
  expect(cards()).toEqual([`card: ${WORDS}`]);
});

test("words cut before their end stay as a card", async () => {
  const result = p.offer(ended());
  await settle();
  heard[0]!(undefined);
  expect((await result).delivered).toBe("card");
  expect(cards()).toEqual([`card: ${WORDS}`]);
});

test("a locked screen, Mute today and Never keep it silent, also when they come during the wait", async () => {
  locked = "blocked";
  expect((await p.offer(ended())).delivered).toBe("card");
  locked = "clear";
  refusal = ANNOUNCE_BUSY;
  const waiting = p.offer(ended("t2"));
  await settle();
  expect(p.event("gone", "mute_today")).toEqual({ ok: true });
  refusal = undefined;
  await advance(PAUSE_LOOK_MS);
  expect((await waiting).delivered).toBe("card");
  value.proactivity.mutedUntil = null;
  value.proactivity.silenced = [{ key: "task:all", label: "Background tasks", why: "never" }];
  expect((await p.offer(ended("t3"))).delivered).toBe("card");
  expect(said).toEqual([]);
});

test("told twice with no answer, tasks are not silenced", async () => {
  for (const id of ["t1", "t2"]) {
    const told = p.offer(ended(id));
    await settle();
    heard.at(-1)!(now);
    await told;
    await advance(IGNORE_AFTER_MS);
  }
  expect(value.proactivity.silenced).toEqual([]);
});

test("a task that waits for an answer still needs Speak first", async () => {
  const waiting = { ...ended(), action: { kind: "open_task" as const, taskId: "11111111-1111-4111-8111-000000000001", asks: true as const } };
  expect((await p.offer(waiting)).delivered).toBe("card");
  expect(said).toEqual([]);
});

test("a stop during the wait or the speech ends the offer and leaves no timer", async () => {
  const speaking = p.offer(ended("t1"));
  await settle();
  refusal = ANNOUNCE_BUSY;
  const waiting = p.offer(ended("t2"));
  await settle();
  p.stop();
  expect([(await speaking).delivered, (await waiting).delivered]).toEqual(["dropped", "dropped"]);
  expect(timers).toEqual([]);
});
