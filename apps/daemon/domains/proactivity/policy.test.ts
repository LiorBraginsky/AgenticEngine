import { describe, expect, test } from "bun:test";
import { decide, evaluate, inQuietHours, SIGNAL_IDS, unknownSignals, type HostSignals, type PolicyInput } from "./policy.js";

const clearSignals = (): HostSignals => Object.fromEntries(SIGNAL_IDS.map((id) => [id, "clear"])) as HostSignals;
const base = (over: Partial<PolicyInput> = {}): PolicyInput => ({
  level: "armed",
  signals: clearSignals(),
  nowMinutes: 12 * 60,
  quietHours: { start: "21:00", end: "08:00" },
  privatePlace: false,
  mutedToday: false,
  silenced: false,
  voiceOpen: true,
  ...over,
});

describe("decide", () => {
  test("armed + every check clear → speak", () => {
    expect(decide(base())).toMatchObject({ action: "speak", reason: "allowed" });
  });

  test("never and once never speak on their own", () => {
    expect(decide(base({ level: "never" }))).toMatchObject({ action: "card", reason: "level" });
    expect(decide(base({ level: "once" }))).toMatchObject({ action: "card", reason: "level" });
  });

  for (const id of SIGNAL_IDS.filter((s) => s !== "headphones")) {
    test(`${id} blocked → card; ${id} unknown → card (fail closed)`, () => {
      expect(decide(base({ signals: { ...clearSignals(), [id]: "blocked" } }))).toMatchObject({ action: "card", reason: id });
      expect(decide(base({ signals: { ...clearSignals(), [id]: "unknown" } }))).toMatchObject({ action: "card", reason: id });
    });
  }

  test("no headphones: speaks only where the place is marked private", () => {
    const noPhones = { ...clearSignals(), headphones: "blocked" as const };
    expect(decide(base({ signals: noPhones }))).toMatchObject({ action: "card", reason: "private_audio" });
    expect(decide(base({ signals: { ...clearSignals(), headphones: "unknown" } }))).toMatchObject({ action: "card", reason: "private_audio" });
    expect(decide(base({ signals: noPhones, privatePlace: true }))).toMatchObject({ action: "speak" });
  });

  test("mute today, silenced trigger, quiet hours, closed or muted voice → card", () => {
    expect(decide(base({ mutedToday: true })).reason).toBe("muted_today");
    expect(decide(base({ silenced: true })).reason).toBe("silenced");
    expect(decide(base({ nowMinutes: 22 * 60 })).reason).toBe("quiet_hours");
    expect(decide(base({ voiceOpen: false })).reason).toBe("voice_open");
  });

  test("a host with no detectors never speaks", () => {
    expect(decide(base({ signals: unknownSignals(), privatePlace: true })).action).toBe("card");
  });

  test("evaluate lists every check once, in order", () => {
    const ids = evaluate(base()).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("level");
  });
});

describe("quiet hours", () => {
  const q = { start: "21:00", end: "08:00" };
  test("wraps across midnight, end exclusive", () => {
    expect(inQuietHours(21 * 60, q)).toBe(true);
    expect(inQuietHours(23 * 60 + 59, q)).toBe(true);
    expect(inQuietHours(0, q)).toBe(true);
    expect(inQuietHours(7 * 60 + 59, q)).toBe(true);
    expect(inQuietHours(8 * 60, q)).toBe(false);
    expect(inQuietHours(20 * 60 + 59, q)).toBe(false);
  });
  test("same-day range and an empty range", () => {
    expect(inQuietHours(13 * 60, { start: "12:00", end: "14:00" })).toBe(true);
    expect(inQuietHours(14 * 60, { start: "12:00", end: "14:00" })).toBe(false);
    expect(inQuietHours(13 * 60, { start: "10:00", end: "10:00" })).toBe(false);
  });
});
