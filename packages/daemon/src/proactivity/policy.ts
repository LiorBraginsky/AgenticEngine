/**
 * The speak-first decision (ADR-0022 §1-3, spec proactivity-speak-first D2-D3). Pure: every input
 * is passed in, so the whole table is unit-tested without a clock, a Mac or a voice session.
 */

/** One check's state. Anything but "clear" blocks speech (fail closed). */
export type CheckState = "clear" | "blocked" | "unknown";

/** Host signals (ADR-0022 §3). A source that cannot tell reports "unknown". */
export const SIGNAL_IDS = ["locked", "mic_in_use", "camera_in_use", "screen_shared", "focus", "meeting", "headphones"] as const;
export type SignalId = (typeof SIGNAL_IDS)[number];
export type HostSignals = Record<SignalId, CheckState>;

/** Every check, in the order "why" names them. */
export const CHECK_IDS = [
  "level",
  "muted_today",
  "silenced",
  "quiet_hours",
  // Engine-side checks come before host signals: the service skips reading the host when one of
  // these already blocks, so the first block (the "why") must be one of them.
  "voice_open",
  "locked",
  "mic_in_use",
  "camera_in_use",
  "screen_shared",
  "focus",
  "meeting",
  "private_audio",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

export const CHECK_LABELS: Record<CheckId, string> = {
  level: "Speak first is allowed",
  muted_today: "Not muted for today",
  silenced: "Not silenced for this trigger",
  quiet_hours: "Outside quiet hours",
  locked: "Mac is unlocked",
  mic_in_use: "No other app uses the microphone (calls)",
  camera_in_use: "Camera is not in use",
  screen_shared: "Screen is not shared or recorded",
  focus: "Focus / Do Not Disturb is off",
  meeting: "No calendar meeting now",
  private_audio: "Headphones on, or this place is marked private",
  voice_open: "Voice is on and quiet (not muted)",
};

export type SpeakLevel = "never" | "once" | "armed";

export interface PolicyInput {
  level: SpeakLevel;
  signals: HostSignals;
  /** Minutes since local midnight, now. */
  nowMinutes: number;
  quietHours: { start: string; end: string };
  privatePlace: boolean;
  mutedToday: boolean;
  silenced: boolean;
  /** A voice session is open, unmuted and nobody is talking. */
  voiceOpen: boolean;
}

export interface Check {
  id: CheckId;
  state: CheckState;
}

export interface Decision {
  /** speak: say it aloud now; card: show it silently. */
  action: "speak" | "card";
  /** "allowed", or the first check that is not clear. */
  reason: CheckId | "allowed";
  checks: Check[];
}

/** "HH:MM" → minutes since midnight. The schema guarantees the format. */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** True inside [start, end); a range that crosses midnight wraps. start == end means no quiet hours. */
export function inQuietHours(nowMinutes: number, q: { start: string; end: string }): boolean {
  const s = minutesOf(q.start);
  const e = minutesOf(q.end);
  if (s === e) return false;
  return s < e ? nowMinutes >= s && nowMinutes < e : nowMinutes >= s || nowMinutes < e;
}

const bool = (blocked: boolean): CheckState => (blocked ? "blocked" : "clear");

/** Every check's state for this moment (Settings shows them; decide() uses them). */
export function evaluate(i: PolicyInput): Check[] {
  const s = i.signals;
  // Private audio: headphones are clear on their own; otherwise the user's "private place" mark.
  const privateAudio: CheckState = s.headphones === "clear" || i.privatePlace ? "clear" : s.headphones === "blocked" ? "blocked" : "unknown";
  const states: Record<CheckId, CheckState> = {
    level: bool(i.level !== "armed"),
    muted_today: bool(i.mutedToday),
    silenced: bool(i.silenced),
    quiet_hours: bool(inQuietHours(i.nowMinutes, i.quietHours)),
    locked: s.locked,
    mic_in_use: s.mic_in_use,
    camera_in_use: s.camera_in_use,
    screen_shared: s.screen_shared,
    focus: s.focus,
    meeting: s.meeting,
    private_audio: privateAudio,
    voice_open: bool(!i.voiceOpen),
  };
  return CHECK_IDS.map((id) => ({ id, state: states[id] }));
}

export function decide(i: PolicyInput): Decision {
  const checks = evaluate(i);
  const first = checks.find((c) => c.state !== "clear");
  return first ? { action: "card", reason: first.id, checks } : { action: "speak", reason: "allowed", checks };
}

/** Every host signal unknown: what a host with no detectors reports. */
export function unknownSignals(): HostSignals {
  return Object.fromEntries(SIGNAL_IDS.map((id) => [id, "unknown"])) as HostSignals;
}
